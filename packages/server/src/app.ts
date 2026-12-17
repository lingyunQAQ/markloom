import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono, type Context } from 'hono';
import {
  AliyunPanAdapter,
  AuthManager,
  computeContentHash,
  computeLineDiff,
  GlobalInboxStore,
  loadSyncConfig,
  maskSyncConfig,
  resolveSafePath,
  saveSyncConfig,
  SyncEngine,
  WebDavAdapter,
  WorkspaceManager,
  type AgentWritePolicy,
  type CommitActor,
  type CommitAuthorType,
  type ProposalOperation,
  type ProposalStatus,
  type PublicUser,
  type SyncAdapter,
  type SyncConfig,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceServices,
} from '@markloom/core';
import { claimIdeaIntoWorkspace } from './collab-helpers.js';

export type ServerDeployMode = 'local' | 'server';

export interface EmbeddedWebAsset {
  mime: string;
  base64: string;
}

export interface SyncStatusInfo {
  syncing: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  lastSummary: string | null;
}

export interface CreateAppOptions {
  mode?: ServerDeployMode;
  vaultDir?: string;
  workspacesDir?: string;
  hubDataDir?: string;
  webDistDir?: string;
  embeddedWebAssets?: Record<string, EmbeddedWebAsset>;
  isSea?: boolean;
  accessToken?: string;
  workspaceManager?: WorkspaceManager;
}

type AppBindings = {
  Variables: {
    currentUser: PublicUser | null;
  };
};

class HttpStatusError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function createAdapterFromConfig(vaultDir: string, config: SyncConfig): SyncAdapter {
  if (config.provider === 'jianguoyun') {
    return new WebDavAdapter({
      kind: 'jianguoyun',
      endpoint: config.jianguoyun.endpoint,
      username: config.jianguoyun.username,
      password: config.jianguoyun.password,
      remoteDir: config.jianguoyun.remoteDir,
    });
  }
  if (config.provider === 'webdav') {
    return new WebDavAdapter({
      kind: 'webdav',
      endpoint: config.webdav.endpoint,
      username: config.webdav.username,
      password: config.webdav.password,
      remoteDir: config.webdav.remoteDir,
    });
  }
  if (config.provider === 'aliyunpan') {
    return new AliyunPanAdapter({
      config: config.aliyunpan,
      onTokenUpdate: async (tokens) => {
        await saveSyncConfig(vaultDir, {
          aliyunpan: {
            ...config.aliyunpan,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            expiresAt: tokens.expiresAt,
            driveId: tokens.driveId ?? config.aliyunpan.driveId,
          },
        });
      },
    });
  }
  throw new Error('请先在同步设置中选择并启用一个云存储服务（坚果云 / 阿里云盘 / WebDAV）');
}

function resolveActor(c: Context<AppBindings>, mode: ServerDeployMode): CommitActor {
  const user = c.get('currentUser');
  if (user) {
    return { id: user.id, name: user.displayName || user.username, type: 'human' };
  }
  const headerActor = c.req.header('x-markloom-actor')?.trim();
  if (headerActor) {
    return { id: headerActor, name: headerActor, type: 'human' };
  }
  return {
    id: mode === 'server' ? 'system' : 'local-user',
    name: mode === 'server' ? '系统用户' : '本地用户',
    type: 'human',
  };
}

export function createMarkLoomApp(options: CreateAppOptions): Hono<AppBindings> {
  const mode: ServerDeployMode = options.mode === 'server' ? 'server' : 'local';

  const manager =
    options.workspaceManager ??
    (options.workspacesDir
      ? new WorkspaceManager({
          workspacesRoot: options.workspacesDir,
          hubDataDir: options.hubDataDir,
          allowExternalPaths: mode === 'local',
        })
      : new WorkspaceManager({
          singleVaultDir: options.vaultDir ?? './demo-vault',
          hubDataDir: options.hubDataDir,
        }));

  const auth = new AuthManager(manager.hubDataDir);
  const globalInbox = new GlobalInboxStore(manager.hubDataDir);
  const app = new Hono<AppBindings>();

  // 按工作区防抖调度自动云同步，写操作后静默增量同步且不阻塞主请求
  const syncStates = new Map<string, SyncStatusInfo>();
  const syncTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const syncDirty = new Map<string, boolean>();
  const syncInFlight = new Set<string>();

  const getSyncStatus = (wid: string): SyncStatusInfo =>
    syncStates.get(wid) ?? {
      syncing: false,
      lastSyncAt: null,
      lastError: null,
      lastSummary: null,
    };

  const executeWorkspaceSync = async (
    services: WorkspaceServices,
    actor: CommitActor
  ) => {
    const wid = services.meta.id;
    syncInFlight.add(wid);
    const prev = getSyncStatus(wid);
    syncStates.set(wid, { ...prev, syncing: true, lastError: null });
    try {
      const cfg = await loadSyncConfig(services.vault.rootDir);
      const adapter = createAdapterFromConfig(services.vault.rootDir, cfg);
      const engine = new SyncEngine(services.vault.rootDir, adapter);
      const report = await engine.sync();

      if (report.downloaded.length > 0 || report.deletedLocal.length > 0) {
        await services.history.archiveExternalChanges({
          actor,
          source: 'sync',
          message: `云同步更新（下载 ${report.downloaded.length} 篇，本地删除 ${report.deletedLocal.length} 篇）`,
        });
      }

      const summary =
        report.errors.length > 0
          ? `同步异常：${report.errors[0]}`
          : `上传 ${report.uploaded.length} · 下载 ${report.downloaded.length} · 冲突 ${report.conflicts.length}`;
      syncStates.set(wid, {
        syncing: false,
        lastSyncAt: report.finishedAt,
        lastError: report.errors[0] ?? null,
        lastSummary: summary,
      });
      return report;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      syncStates.set(wid, {
        syncing: false,
        lastSyncAt: prev.lastSyncAt,
        lastError: msg,
        lastSummary: prev.lastSummary,
      });
      throw err;
    } finally {
      syncInFlight.delete(wid);
      if (syncDirty.get(wid)) {
        syncDirty.delete(wid);
        scheduleAutoSync(services, actor);
      }
    }
  };

  const scheduleAutoSync = (services: WorkspaceServices, actor: CommitActor) => {
    const wid = services.meta.id;
    const existingTimer = syncTimers.get(wid);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
      syncTimers.delete(wid);
      void (async () => {
        try {
          const cfg = await loadSyncConfig(services.vault.rootDir);
          if (cfg.provider === 'none' || !cfg.autoSyncOnSave) return;
          if (syncInFlight.has(wid)) {
            syncDirty.set(wid, true);
            return;
          }
          await executeWorkspaceSync(services, actor);
        } catch {
          // 错误已记录到 syncStates，供前端 /sync/status 展示
        }
      })();
    }, 2500);
    // 不阻止测试/CLI 进程正常退出
    timer.unref?.();
    syncTimers.set(wid, timer);
  };

  let readyPromise: Promise<void> | null = null;
  const ensureReady = (): Promise<void> => {
    if (!readyPromise) {
      readyPromise = manager.init();
    }
    return readyPromise;
  };

  app.use('*', async (c, next) => {
    await ensureReady();
    c.set('currentUser', null);
    return next();
  });

  // 鉴权中间件：支持 local 模式可选单 Token，或 server 模式多用户账号体系
  app.use('/api/*', async (c, next) => {
    const reqPath = c.req.path;
    if (reqPath === '/api/health') {
      return next();
    }

    const isAssetGetRequest =
      c.req.method === 'GET' &&
      (/^\/api\/assets\/[^/]+$/.test(reqPath) || /^\/api\/w\/[^/]+\/assets\/[^/]+$/.test(reqPath));
    const queryToken = isAssetGetRequest ? (c.req.query('token') ?? '') : '';

    if (mode === 'server') {
      if (reqPath === '/api/auth/setup' || reqPath === '/api/auth/login') {
        return next();
      }
      const authHeader = c.req.header('authorization') ?? '';
      const headerToken = c.req.header('x-markloom-token') ?? '';
      const bearer = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : headerToken.trim() || queryToken.trim();
      if (!bearer) {
        return c.json({ error: '服务器模式需要登录后访问，请先登录或初始化账号' }, 401);
      }
      const user = await auth.verifyToken(bearer);
      if (!user) {
        return c.json({ error: '登录会话已失效，请重新登录' }, 401);
      }
      c.set('currentUser', user);
      return next();
    }

    if (options.accessToken) {
      const authHeader = c.req.header('authorization') ?? '';
      const headerToken = c.req.header('x-markloom-token') ?? '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (
        bearer !== options.accessToken &&
        headerToken !== options.accessToken &&
        queryToken !== options.accessToken
      ) {
        return c.json({ error: '未授权访问，请先填写有效的访问令牌（Token）' }, 401);
      }
    }
    return next();
  });

  const resolveWorkspace = (
    c: Context<AppBindings>,
    requiredRole: WorkspaceRole
  ): WorkspaceServices => {
    const wid = c.req.param('wid');
    let services: WorkspaceServices;
    try {
      services = manager.getWorkspaceServices(wid || undefined);
    } catch (err) {
      throw new HttpStatusError(err instanceof Error ? err.message : String(err), 404);
    }

    if (mode === 'server') {
      const user = c.get('currentUser');
      if (!manager.canAccess(services.meta, user, requiredRole)) {
        throw new HttpStatusError(
          `无权访问项目「${services.meta.name}」（需要 ${requiredRole} 权限）`,
          403
        );
      }
    }
    return services;
  };

  app.onError((err, c) => {
    if (err instanceof HttpStatusError) {
      return c.json({ error: err.message }, err.status as 400 | 401 | 403 | 404);
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  });

  // 健康检查与环境元数据
  app.get('/api/health', async (c) => {
    const defaultId = manager.getDefaultWorkspaceId();
    const defaultServices = defaultId ? manager.getWorkspaceServices(defaultId) : null;
    const hasUsers = mode === 'server' ? await auth.hasAnyUser() : false;
    return c.json({
      ok: true,
      name: 'MarkLoom',
      version: '0.3.0',
      mode,
      isSingleVaultMode: manager.isSingleVaultMode,
      vaultName: defaultServices?.meta.name ?? 'MarkLoom',
      defaultWorkspaceId: defaultId,
      authRequired: mode === 'server' || Boolean(options.accessToken),
      needsSetup: mode === 'server' && !hasUsers,
    });
  });

  // ================= 服务器模式多用户认证路由 =================
  app.post('/api/auth/setup', async (c) => {
    if (mode !== 'server') {
      return c.json({ error: '仅服务器模式支持初始化账号体系' }, 400);
    }
    const body = (await c.req.json()) as {
      username?: string;
      displayName?: string;
      password?: string;
    };
    const result = await auth.setupAdmin({
      username: body.username ?? '',
      displayName: body.displayName,
      password: body.password ?? '',
    });
    await manager.grantOwnerToAll(result.user);
    return c.json(result, 201);
  });

  app.post('/api/auth/login', async (c) => {
    if (mode !== 'server') {
      return c.json({ error: '当前为本地免登录模式' }, 400);
    }
    const body = (await c.req.json()) as { username?: string; password?: string };
    try {
      const result = await auth.login(body.username ?? '', body.password ?? '');
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 401);
    }
  });

  app.get('/api/auth/me', (c) => {
    return c.json({ user: c.get('currentUser'), mode });
  });

  app.get('/api/users', async (c) => {
    if (mode !== 'server') {
      return c.json({ users: [] });
    }
    const users = await auth.listUsers();
    return c.json({ users });
  });

  app.post('/api/users', async (c) => {
    if (mode !== 'server') {
      return c.json({ error: '仅服务器模式支持创建协作账号' }, 400);
    }
    const currentUser = c.get('currentUser');
    if (!currentUser?.isAdmin) {
      return c.json({ error: '仅管理员可创建新协作账号' }, 403);
    }
    const body = (await c.req.json()) as {
      username?: string;
      displayName?: string;
      password?: string;
      isAdmin?: boolean;
    };
    const user = await auth.createUser({
      username: body.username ?? '',
      displayName: body.displayName,
      password: body.password ?? '',
      isAdmin: Boolean(body.isAdmin),
    });
    return c.json({ user }, 201);
  });

  // ================= 全局「随手一记」灵感池（先丢后认领，热冷分页） =================
  app.get('/api/inbox/ideas', async (c) => {
    const status = (c.req.query('status') as 'open' | 'claimed' | 'all' | undefined) ?? 'all';
    const rawLimit = Number(c.req.query('limit') || 30);
    const cursor = c.req.query('cursor') || undefined;
    const page = await globalInbox.listIdeasPage({
      status,
      limit: Number.isFinite(rawLimit) ? rawLimit : 30,
      cursor,
    });
    return c.json({
      ideas: page.items,
      totalOpen: page.totalOpen,
      totalClaimed: page.totalClaimed,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    });
  });

  app.post('/api/inbox/ideas', async (c) => {
    const body = (await c.req.json()) as { content?: string; source?: string };
    const actor = resolveActor(c, mode);
    const idea = await globalInbox.addIdea({
      content: body.content ?? '',
      author: { id: actor.id, name: actor.name, type: 'human' },
      source: body.source ?? 'web',
    });
    return c.json({ idea }, 201);
  });

  app.post('/api/inbox/ideas/:id/claim', async (c) => {
    const id = c.req.param('id');
    const body = (await c.req.json()) as {
      workspaceId?: string;
      mode?: 'append_inbox' | 'create_note';
      notePath?: string;
    };
    const targetId = body.workspaceId || manager.getDefaultWorkspaceId();
    const target = manager.getWorkspaceServices(targetId);

    if (mode === 'server') {
      const user = c.get('currentUser');
      if (!manager.canAccess(target.meta, user, 'editor')) {
        return c.json({ error: `无权将灵感认领到项目「${target.meta.name}」` }, 403);
      }
    }

    const actor = resolveActor(c, mode);
    const result = await claimIdeaIntoWorkspace({
      ideaId: id,
      target,
      globalInbox,
      actor,
      mode: body.mode,
      notePath: body.notePath,
    });
    scheduleAutoSync(target, actor);
    return c.json(result);
  });

  app.delete('/api/inbox/ideas/:id', async (c) => {
    const deleted = await globalInbox.deleteIdea(c.req.param('id'));
    return c.json({ deleted });
  });

  // ================= 多项目工作区管理 =================
  app.get('/api/workspaces', async (c) => {
    const user = c.get('currentUser');
    const list = manager.listWorkspaces(mode === 'server' ? user : null);
    const workspaces = await Promise.all(
      list.map(async (meta) => {
        const services = manager.getWorkspaceServices(meta.id);
        const [notes, pendingProps, commitCount, externalChanges] = await Promise.all([
          services.vault.listNotes(),
          services.proposals.listProposals('pending'),
          services.history.getCommitCount(),
          services.history.scanExternalChanges(),
        ]);
        return {
          ...meta,
          stats: {
            noteCount: notes.length,
            pendingProposals: pendingProps.length,
            commitCount,
            externalChanges: externalChanges.length,
          },
        };
      })
    );
    return c.json({
      workspaces,
      defaultWorkspaceId: workspaces[0]?.id ?? manager.getDefaultWorkspaceId(),
      isSingleVaultMode: manager.isSingleVaultMode,
      allowExternalPaths: manager.allowExternalPaths,
    });
  });

  app.post('/api/workspaces', async (c) => {
    const body = (await c.req.json()) as {
      id?: string;
      name?: string;
      description?: string;
      externalPath?: string;
      agentPolicy?: AgentWritePolicy;
    };
    const meta = await manager.createWorkspace({
      id: body.id,
      name: body.name ?? '',
      description: body.description,
      externalPath: body.externalPath,
      agentPolicy: body.agentPolicy,
      owner: c.get('currentUser'),
    });
    return c.json({ workspace: meta }, 201);
  });

  app.patch('/api/workspaces/:wid', async (c) => {
    const wid = c.req.param('wid');
    const services = manager.getWorkspaceServices(wid);
    if (mode === 'server') {
      const user = c.get('currentUser');
      if (!manager.canAccess(services.meta, user, 'owner')) {
        return c.json({ error: '仅项目所有者或管理员可修改工作区设置与成员权限' }, 403);
      }
    }

    const body = (await c.req.json()) as {
      name?: string;
      description?: string;
      agentPolicy?: AgentWritePolicy;
      members?: WorkspaceMember[];
    };
    const updated = await manager.updateWorkspace(wid, body);
    return c.json({ workspace: updated });
  });

  // 生成开箱即用的 MCP 客户端配置片段
  app.get('/api/mcp/snippet', (c) => {
    const wid = c.req.query('workspace');
    const agentName = c.req.query('agent')?.trim();
    const services = manager.getWorkspaceServices(wid || undefined);
    const cliDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');

    const args = options.isSea ? ['mcp'] : [cliDist, 'mcp'];
    if (!manager.isSingleVaultMode) {
      args.push('--workspaces', manager.workspacesRoot);
    } else {
      args.push('--vault', services.meta.rootDir);
    }
    if (agentName) {
      args.push('--agent', agentName);
    }

    const mcpSnippet = {
      mcpServers: {
        [agentName ? `markloom-${agentName}` : 'markloom']: {
          command: options.isSea ? process.execPath : 'node',
          args,
        },
      },
    };
    return c.json({
      vaultDir: services.meta.rootDir,
      workspacesRoot: manager.isSingleVaultMode ? null : manager.workspacesRoot,
      snippet: mcpSnippet,
      skills: [
        {
          name: 'inbox-organizer',
          title: 'Inbox 灵感整理',
          description: '自动梳理全局或项目灵感碎片并归档为结构化笔记',
          path: 'skills/inbox-organizer/SKILL.md',
        },
        {
          name: 'weekly-digest',
          title: '周报汇总',
          description: '聚合近期更新的笔记生成周报提案',
          path: 'skills/weekly-digest/SKILL.md',
        },
        {
          name: 'note-polisher',
          title: '笔记润色与双链',
          description: '优化排版、补全 Frontmatter 与双链引用并提交审阅或直写上链',
          path: 'skills/note-polisher/SKILL.md',
        },
      ],
    });
  });

  // ================= 工作区作用域统一子路由（无冗余代码） =================
  const workspaceApi = new Hono<AppBindings>();

  workspaceApi.get('/notes', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const q = c.req.query('q');
    const tag = c.req.query('tag');
    const [notes, tree] = await Promise.all([services.vault.listNotes(), services.vault.getTree()]);
    const allTags = Array.from(new Set(notes.flatMap((n) => n.tags))).sort((a, b) =>
      a.localeCompare(b, 'zh-Hans-CN')
    );
    const hits = q || tag ? await services.vault.searchNotes({ query: q, tag }) : null;
    return c.json({ notes, tree, tags: allTags, hits, workspace: services.meta });
  });

  workspaceApi.get('/notes/content', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const relPath = c.req.query('path');
    if (!relPath) {
      return c.json({ error: '缺少 path 查询参数' }, 400);
    }
    try {
      const note = await services.vault.readNote(relPath);
      return c.json({ note });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, code === 'ENOENT' ? 404 : 400);
    }
  });

  workspaceApi.put('/notes/content', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const body = (await c.req.json()) as {
      path?: string;
      content?: string;
      expectedHash?: string | null;
      force?: boolean;
      commitMessage?: string;
    };
    if (!body.path || typeof body.content !== 'string') {
      return c.json({ error: '请提供合法的 path 与 content' }, 400);
    }

    const { relPosix } = resolveSafePath(services.vault.rootDir, body.path);
    const actor = resolveActor(c, mode);

    const result = await services.history.runExclusive(async (tx) => {
      const existing = await services.vault.readRaw(relPosix);
      const currentHash = existing !== null ? computeContentHash(existing) : null;

      if (body.expectedHash !== undefined && !body.force && currentHash !== body.expectedHash) {
        return {
          conflict: true as const,
          currentHash,
          latestContent: existing ?? '',
          diff: computeLineDiff(existing ?? '', body.content!),
        };
      }

      const meta = await services.vault.writeNote(relPosix, body.content!);
      const commit = await tx.recordFileChanges({
        changes: [{ path: relPosix, beforeContent: existing, afterContent: body.content! }],
        message:
          body.commitMessage?.trim() ||
          `${existing === null ? '新建笔记' : '编辑更新'} ${relPosix}`,
        author: actor,
        source: 'web',
      });
      return { conflict: false as const, meta, commit };
    });

    if (result.conflict) {
      return c.json(
        {
          error: '检测到并发修改冲突：该文档已被他人或 Agent 更新，请确认合并方式',
          conflict: true,
          currentHash: result.currentHash,
          latestContent: result.latestContent,
          diff: result.diff,
        },
        409
      );
    }

    scheduleAutoSync(services, actor);
    return c.json({ meta: result.meta, commit: result.commit });
  });

  workspaceApi.delete('/notes/content', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const relPath = c.req.query('path');
    if (!relPath) {
      return c.json({ error: '缺少 path 查询参数' }, 400);
    }

    const { relPosix } = resolveSafePath(services.vault.rootDir, relPath);
    const actor = resolveActor(c, mode);

    const res = await services.history.runExclusive(async (tx) => {
      const existing = await services.vault.readRaw(relPosix);
      const deleted = await services.vault.deleteNote(relPosix);
      const commit =
        deleted && existing !== null
          ? await tx.recordFileChanges({
              changes: [{ path: relPosix, beforeContent: existing, afterContent: null }],
              message: `删除笔记 ${relPosix}`,
              author: actor,
              source: 'web',
            })
          : null;
      return { deleted, commit };
    });

    scheduleAutoSync(services, actor);
    return c.json(res);
  });

  workspaceApi.post('/notes/move', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const body = (await c.req.json()) as { fromPath?: string; toPath?: string };
    if (!body.fromPath?.trim() || !body.toPath?.trim()) {
      return c.json({ error: '请提供合法的源路径 fromPath 与目标路径 toPath' }, 400);
    }

    const actor = resolveActor(c, mode);
    const result = await services.history.runExclusive(async (tx) => {
      const moved = await services.vault.renameNote(body.fromPath!, body.toPath!);
      const commit = await tx.recordFileChanges({
        changes: [
          { path: moved.fromPath, beforeContent: moved.content, afterContent: null },
          { path: moved.toPath, beforeContent: null, afterContent: moved.content },
        ],
        message: `重命名/移动文档：${moved.fromPath} -> ${moved.toPath}`,
        author: actor,
        source: 'web',
      });
      return { ...moved, commit };
    });

    scheduleAutoSync(services, actor);
    return c.json(result);
  });

  workspaceApi.post('/assets/upload', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const formData = await c.req.formData();
    const rawFile = formData.get('file');
    if (!(rawFile instanceof File)) {
      return c.json({ error: '请通过 file 字段上传图片文件' }, 400);
    }

    const buffer = Buffer.from(await rawFile.arrayBuffer());
    const saved = await services.vault.saveImageAsset({
      buffer,
      originalName: rawFile.name,
      mimeType: rawFile.type,
    });
    return c.json(
      {
        ...saved,
        markdown: `![图片](${saved.relPath})`,
      },
      201
    );
  });

  workspaceApi.get('/assets/:filename', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const filename = c.req.param('filename');
    const asset = await services.vault.readAsset(`assets/${filename}`);
    if (!asset) {
      return c.json({ error: '图片资源不存在' }, 404);
    }
    return new Response(new Uint8Array(asset.buffer), {
      status: 200,
      headers: {
        'Content-Type': asset.mimeType,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  workspaceApi.post('/inbox', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const body = (await c.req.json()) as { entry?: string; source?: string };
    if (!body.entry?.trim()) {
      return c.json({ error: '速记内容不能为空' }, 400);
    }
    const actor = resolveActor(c, mode);
    const res = await services.history.runExclusive(async (tx) => {
      const beforeContent = await services.vault.readRaw('Inbox.md');
      const meta = await services.vault.appendInbox(body.entry!, body.source || actor.name);
      const afterContent = await services.vault.readRaw('Inbox.md');
      const commit = await tx.recordFileChanges({
        changes: [{ path: 'Inbox.md', beforeContent, afterContent }],
        message: `记录至项目 Inbox：${body.entry!.trim().slice(0, 36)}`,
        author: actor,
        source: 'inbox',
      });
      return { meta, commit };
    });
    scheduleAutoSync(services, actor);
    return c.json(res);
  });
  workspaceApi.get('/proposals', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const status = c.req.query('status') as ProposalStatus | undefined;
    const list = await services.proposals.listProposals(status);
    return c.json({ proposals: list });
  });

  workspaceApi.post('/proposals', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const body = (await c.req.json()) as {
      targetPath?: string;
      operation?: ProposalOperation;
      content?: string;
      sectionHeading?: string;
      appendIfMissing?: boolean;
      author?: string;
      reason?: string;
    };
    if (!body.targetPath || !body.operation || typeof body.content !== 'string') {
      return c.json({ error: '缺少 targetPath / operation / content' }, 400);
    }
    const proposal = await services.proposals.createProposal({
      targetPath: body.targetPath,
      operation: body.operation,
      content: body.content,
      sectionHeading: body.sectionHeading,
      appendIfMissing: body.appendIfMissing,
      author: body.author,
      authorType: 'agent',
      reason: body.reason || '通过工作台提交的变更提案',
    });
    return c.json({ proposal }, 201);
  });

  workspaceApi.post('/proposals/:id/approve', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
    const reviewer = resolveActor(c, mode);

    const result = await services.history.runExclusive(async (tx) => {
      const existingBefore = await (async () => {
        const p = await services.proposals.getProposal(id);
        return p ? services.vault.readRaw(p.targetPath) : null;
      })();

      const approved = await services.proposals.approveProposal(id, {
        force: Boolean(body.force),
        reviewedBy: reviewer.name,
      });

      const commit = await tx.recordFileChanges({
        changes: [
          {
            path: approved.targetPath,
            beforeContent: existingBefore,
            afterContent: approved.proposedContent,
          },
        ],
        message: `合并提案：${approved.reason}`,
        author: {
          id: approved.author,
          name: approved.author,
          type: approved.authorType ?? 'agent',
        },
        reviewedBy: { id: reviewer.id, name: reviewer.name },
        source: 'proposal',
        proposalId: approved.id,
      });

      if (commit) {
        await services.proposals.attachCommitId(approved.id, commit.id);
        approved.commitId = commit.id;
      }

      return { proposal: approved, commit };
    });

    scheduleAutoSync(services, reviewer);
    return c.json(result);
  });

  workspaceApi.post('/proposals/:id/reject', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { note?: string };
    const proposal = await services.proposals.rejectProposal(id, body.note);
    return c.json({ proposal });
  });

  // 线性文档提交历史 API（注意静态路径必须在 :commitId 之前）
  workspaceApi.get('/history', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const limit = Number(c.req.query('limit') || 30);
    const cursor = c.req.query('cursor') || undefined;
    const authorType = c.req.query('authorType') as CommitAuthorType | undefined;
    const authorName = c.req.query('author');
    const docPath = c.req.query('path');

    const [page, headCommitId, externalChanges] = await Promise.all([
      services.history.listCommitsPage({
        limit: Number.isFinite(limit) ? limit : 30,
        cursor,
        authorType,
        authorName,
        path: docPath,
      }),
      services.history.getHeadCommitId(),
      services.history.scanExternalChanges(),
    ]);

    return c.json({
      commits: page.commits,
      totalCount: page.totalCount,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
      headCommitId,
      externalChangeCount: externalChanges.length,
    });
  });

  workspaceApi.get('/history/external-changes', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const changes = await services.history.scanExternalChanges();
    return c.json({ changes });
  });

  workspaceApi.post('/history/archive-external', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const body = (await c.req.json().catch(() => ({}))) as {
      authorName?: string;
      authorType?: CommitAuthorType;
      message?: string;
    };
    const fallbackActor = resolveActor(c, mode);
    const actor: CommitActor = body.authorName?.trim()
      ? {
          id: body.authorName.trim(),
          name: body.authorName.trim(),
          type: body.authorType ?? 'agent',
        }
      : fallbackActor;

    const commit = await services.history.archiveExternalChanges({
      actor,
      message: body.message,
    });
    return c.json({ commit });
  });

  workspaceApi.get('/history/:commitId', async (c) => {
    const services = resolveWorkspace(c, 'viewer');
    const detail = await services.history.getCommitDetail(c.req.param('commitId'));
    if (!detail) {
      return c.json({ error: '未找到该提交记录' }, 404);
    }
    return c.json({ commit: detail });
  });

  workspaceApi.post('/history/:commitId/rollback', async (c) => {
    const services = resolveWorkspace(c, 'editor');
    const body = (await c.req.json().catch(() => ({}))) as {
      mode?: 'before' | 'to';
      note?: string;
    };
    const actor = resolveActor(c, mode);
    const commit = await services.history.rollbackCommit(c.req.param('commitId'), {
      mode: body.mode === 'to' ? 'to' : 'before',
      actor,
      note: body.note,
    });
    scheduleAutoSync(services, actor);
    return c.json({ commit });
  });

  // 多云增量同步（按项目独立配置）
  workspaceApi.get('/sync/status', (c) => {
    const services = resolveWorkspace(c, 'viewer');
    return c.json({ status: getSyncStatus(services.meta.id) });
  });
  workspaceApi.get('/sync/config', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    const cfg = await loadSyncConfig(services.vault.rootDir);
    return c.json({ config: maskSyncConfig(cfg) });
  });

  workspaceApi.put('/sync/config', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    const patch = (await c.req.json()) as Partial<SyncConfig>;
    const saved = await saveSyncConfig(services.vault.rootDir, patch);
    return c.json({ config: maskSyncConfig(saved) });
  });

  workspaceApi.post('/sync/test', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    try {
      const cfg = await loadSyncConfig(services.vault.rootDir);
      const adapter = createAdapterFromConfig(services.vault.rootDir, cfg);
      const result = await adapter.testConnection();
      return c.json(result, result.ok ? 200 : 400);
    } catch (err) {
      return c.json({ ok: false, message: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  workspaceApi.post('/sync/run', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    const wid = services.meta.id;
    if (syncInFlight.has(wid)) {
      return c.json({ error: '当前项目正在云同步中，请稍候' }, 409);
    }
    const report = await executeWorkspaceSync(services, resolveActor(c, mode));
    return c.json({ report });
  });

  workspaceApi.post('/sync/aliyunpan/qrcode', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    const cfg = await loadSyncConfig(services.vault.rootDir);
    const adapter = new AliyunPanAdapter({ config: cfg.aliyunpan });
    const qr = await adapter.requestQrCode();
    return c.json(qr);
  });

  workspaceApi.get('/sync/aliyunpan/qrcode/:sid', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    const cfg = await loadSyncConfig(services.vault.rootDir);
    const adapter = new AliyunPanAdapter({ config: cfg.aliyunpan });
    const status = await adapter.pollQrCodeStatus(c.req.param('sid'));
    return c.json(status);
  });

  workspaceApi.post('/sync/aliyunpan/exchange', async (c) => {
    const services = resolveWorkspace(c, 'owner');
    const body = (await c.req.json()) as { authCode?: string };
    if (!body.authCode) {
      return c.json({ error: '缺少 authCode' }, 400);
    }
    const cfg = await loadSyncConfig(services.vault.rootDir);
    const adapter = new AliyunPanAdapter({
      config: cfg.aliyunpan,
      onTokenUpdate: async (tokens) => {
        await saveSyncConfig(services.vault.rootDir, {
          provider: 'aliyunpan',
          aliyunpan: {
            ...cfg.aliyunpan,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            expiresAt: tokens.expiresAt,
          },
        });
      },
    });
    await adapter.exchangeAuthCode(body.authCode);
    const updated = await loadSyncConfig(services.vault.rootDir);
    return c.json({ ok: true, config: maskSyncConfig(updated) });
  });

  // 挂载工作区作用域与默认向后兼容路径
  app.route('/api/w/:wid', workspaceApi);
  app.route('/api', workspaceApi);

  // 托管前端静态资源与 SPA Fallback（优先内存内嵌资源以支持单文件 EXE，其次读磁盘 webDistDir）
  if (options.embeddedWebAssets) {
    const assets = options.embeddedWebAssets;
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'API 路由不存在' }, 404);
      }
      const reqRel = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
      const hit =
        assets[reqRel] ??
        assets[`/${reqRel}`] ??
        assets['index.html'] ??
        assets['/index.html'];
      if (!hit) {
        return c.text('内嵌 Web 资源缺失', 404);
      }
      return new Response(Buffer.from(hit.base64, 'base64'), {
        status: 200,
        headers: {
          'Content-Type': hit.mime,
        },
      });
    });
  } else if (options.webDistDir) {
    const distRoot = path.resolve(options.webDistDir);
    app.get('*', async (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'API 路由不存在' }, 404);
      }

      const reqRel = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
      const safeTarget = path.resolve(distRoot, reqRel);
      const inRoot = safeTarget === distRoot || safeTarget.startsWith(distRoot + path.sep);

      const tryServeFile = async (filePath: string): Promise<Response | null> => {
        try {
          const stat = await fs.stat(filePath);
          if (!stat.isFile()) return null;
          const buf = await fs.readFile(filePath);
          const ext = path.extname(filePath).toLowerCase();
          return new Response(buf, {
            status: 200,
            headers: {
              'Content-Type': MIME_MAP[ext] ?? 'application/octet-stream',
            },
          });
        } catch {
          return null;
        }
      };

      if (inRoot) {
        const hit = await tryServeFile(safeTarget);
        if (hit) return hit;
      }

      const fallback = await tryServeFile(path.join(distRoot, 'index.html'));
      if (fallback) return fallback;

      return c.text('MarkLoom Web 构建产物尚未生成，请先执行 pnpm build', 404);
    });
  }

  return app;
}
