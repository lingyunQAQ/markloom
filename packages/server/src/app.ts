import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import {
  AliyunPanAdapter,
  loadSyncConfig,
  maskSyncConfig,
  ProposalStore,
  saveSyncConfig,
  SyncEngine,
  Vault,
  WebDavAdapter,
  type ProposalOperation,
  type ProposalStatus,
  type SyncAdapter,
  type SyncConfig,
} from '@markloom/core';

export interface CreateAppOptions {
  vaultDir: string;
  webDistDir?: string;
  accessToken?: string;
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

export function createMarkLoomApp(options: CreateAppOptions): Hono {
  const vault = new Vault(options.vaultDir);
  const proposals = new ProposalStore(vault);
  const app = new Hono();

  // 可选局域网访问令牌校验（除 /api/health 外均需鉴权）
  if (options.accessToken) {
    app.use('/api/*', async (c, next) => {
      if (c.req.path === '/api/health') {
        return next();
      }
      const auth = c.req.header('authorization') ?? '';
      const headerToken = c.req.header('x-markloom-token') ?? '';
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (bearer !== options.accessToken && headerToken !== options.accessToken) {
        return c.json({ error: '未授权访问，请先填写有效的访问令牌（Token）' }, 401);
      }
      return next();
    });
  }

  app.get('/api/health', (c) => {
    return c.json({
      ok: true,
      name: 'MarkLoom',
      version: '0.1.0',
      vaultName: path.basename(vault.rootDir),
      authRequired: Boolean(options.accessToken),
    });
  });

  // 笔记列表 / 搜索 / 目录树
  app.get('/api/notes', async (c) => {
    const q = c.req.query('q');
    const tag = c.req.query('tag');
    const [notes, tree] = await Promise.all([vault.listNotes(), vault.getTree()]);
    const allTags = Array.from(new Set(notes.flatMap((n) => n.tags))).sort((a, b) =>
      a.localeCompare(b, 'zh-Hans-CN')
    );
    const hits = q || tag ? await vault.searchNotes({ query: q, tag }) : null;
    return c.json({ notes, tree, tags: allTags, hits });
  });

  // 读取单篇笔记详情
  app.get('/api/notes/content', async (c) => {
    const relPath = c.req.query('path');
    if (!relPath) {
      return c.json({ error: '缺少 path 查询参数' }, 400);
    }
    try {
      const note = await vault.readNote(relPath);
      return c.json({ note });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, code === 'ENOENT' ? 404 : 400);
    }
  });

  // 保存或新建笔记
  app.put('/api/notes/content', async (c) => {
    try {
      const body = (await c.req.json()) as { path?: string; content?: string };
      if (!body.path || typeof body.content !== 'string') {
        return c.json({ error: '请提供合法的 path 与 content' }, 400);
      }
      const meta = await vault.writeNote(body.path, body.content);
      return c.json({ meta });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 删除笔记
  app.delete('/api/notes/content', async (c) => {
    const relPath = c.req.query('path');
    if (!relPath) {
      return c.json({ error: '缺少 path 查询参数' }, 400);
    }
    try {
      const deleted = await vault.deleteNote(relPath);
      return c.json({ deleted });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 快捷速记到 Inbox.md
  app.post('/api/inbox', async (c) => {
    try {
      const body = (await c.req.json()) as { entry?: string; source?: string };
      if (!body.entry?.trim()) {
        return c.json({ error: '速记内容不能为空' }, 400);
      }
      const meta = await vault.appendInbox(body.entry, body.source || 'web');
      return c.json({ meta });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // Agent PR 式变更提案 API
  app.get('/api/proposals', async (c) => {
    const status = c.req.query('status') as ProposalStatus | undefined;
    const list = await proposals.listProposals(status);
    return c.json({ proposals: list });
  });

  app.post('/api/proposals', async (c) => {
    try {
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
      const proposal = await proposals.createProposal({
        targetPath: body.targetPath,
        operation: body.operation,
        content: body.content,
        sectionHeading: body.sectionHeading,
        appendIfMissing: body.appendIfMissing,
        author: body.author,
        reason: body.reason || '通过工作台提交的变更提案',
      });
      return c.json({ proposal }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/proposals/:id/approve', async (c) => {
    try {
      const id = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
      const proposal = await proposals.approveProposal(id, { force: Boolean(body.force) });
      return c.json({ proposal });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/proposals/:id/reject', async (c) => {
    try {
      const id = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) as { note?: string };
      const proposal = await proposals.rejectProposal(id, body.note);
      return c.json({ proposal });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 多云同步配置与执行
  app.get('/api/sync/config', async (c) => {
    const cfg = await loadSyncConfig(vault.rootDir);
    return c.json({ config: maskSyncConfig(cfg) });
  });

  app.put('/api/sync/config', async (c) => {
    try {
      const patch = (await c.req.json()) as Partial<SyncConfig>;
      const saved = await saveSyncConfig(vault.rootDir, patch);
      return c.json({ config: maskSyncConfig(saved) });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/sync/test', async (c) => {
    try {
      const cfg = await loadSyncConfig(vault.rootDir);
      const adapter = createAdapterFromConfig(vault.rootDir, cfg);
      const result = await adapter.testConnection();
      return c.json(result, result.ok ? 200 : 400);
    } catch (err) {
      return c.json({ ok: false, message: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/sync/run', async (c) => {
    try {
      const cfg = await loadSyncConfig(vault.rootDir);
      const adapter = createAdapterFromConfig(vault.rootDir, cfg);
      const engine = new SyncEngine(vault.rootDir, adapter);
      const report = await engine.sync();
      return c.json({ report });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 阿里云盘扫码授权流程端点
  app.post('/api/sync/aliyunpan/qrcode', async (c) => {
    try {
      const cfg = await loadSyncConfig(vault.rootDir);
      const adapter = new AliyunPanAdapter({ config: cfg.aliyunpan });
      const qr = await adapter.requestQrCode();
      return c.json(qr);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.get('/api/sync/aliyunpan/qrcode/:sid', async (c) => {
    try {
      const cfg = await loadSyncConfig(vault.rootDir);
      const adapter = new AliyunPanAdapter({ config: cfg.aliyunpan });
      const status = await adapter.pollQrCodeStatus(c.req.param('sid'));
      return c.json(status);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/sync/aliyunpan/exchange', async (c) => {
    try {
      const body = (await c.req.json()) as { authCode?: string };
      if (!body.authCode) {
        return c.json({ error: '缺少 authCode' }, 400);
      }
      const cfg = await loadSyncConfig(vault.rootDir);
      const adapter = new AliyunPanAdapter({
        config: cfg.aliyunpan,
        onTokenUpdate: async (tokens) => {
          await saveSyncConfig(vault.rootDir, {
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
      const updated = await loadSyncConfig(vault.rootDir);
      return c.json({ ok: true, config: maskSyncConfig(updated) });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // 生成开箱即用的 MCP 客户端配置片段
  app.get('/api/mcp/snippet', (c) => {
    const cliDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.js');
    const mcpSnippet = {
      mcpServers: {
        markloom: {
          command: 'node',
          args: [cliDist, 'mcp', '--vault', vault.rootDir],
        },
      },
    };
    return c.json({
      vaultDir: vault.rootDir,
      snippet: mcpSnippet,
      skills: [
        {
          name: 'inbox-organizer',
          title: 'Inbox 灵感整理',
          description: '自动梳理 Inbox.md 碎片并归档为结构化笔记提案',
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
          description: '优化排版、补全 Frontmatter 与双链引用并提交 Diff 审阅',
          path: 'skills/note-polisher/SKILL.md',
        },
      ],
    });
  });

  // 托管前端静态资源与 SPA Fallback
  if (options.webDistDir) {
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
