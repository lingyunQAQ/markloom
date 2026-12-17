import {
  BrowserWebDavClient,
  computeSha256Hex,
  runBrowserWebDavSync,
  type BrowserSyncState,
  type BrowserWebDavConfig,
  type LocalFileSnapshot,
} from './mobile-webdav-sync';
import type {
  AgentWritePolicy,
  CommitDetail,
  DiffLine,
  DocCommit,
  HeadingItem,
  InboxIdea,
  LineDiffSummary,
  MaskedSyncConfig,
  NoteDetail,
  NoteMeta,
  SearchHit,
  SyncProviderKind,
  SyncReport,
  SyncStatusInfo,
  TreeNode,
  WorkspaceSummary,
} from './types';

interface StandaloneSyncConfigFull {
  provider: SyncProviderKind;
  autoSyncOnSave: boolean;
  autoSyncIntervalSec: number;
  jianguoyun: {
    endpoint: string;
    username: string;
    password: string;
    remoteDir: string;
  };
  webdav: {
    endpoint: string;
    username: string;
    password: string;
    remoteDir: string;
  };
}

interface StandaloneWorkspaceData {
  meta: WorkspaceSummary;
  notes: Record<string, LocalFileSnapshot>;
  commits: Array<DocCommit & { fileDiffs: CommitDetail['fileDiffs'] }>;
  syncConfig: StandaloneSyncConfigFull;
  syncState: BrowserSyncState;
}

interface StandaloneRootState {
  defaultWorkspaceId: string;
  workspaces: Record<string, StandaloneWorkspaceData>;
  ideas: InboxIdea[];
}

const STORAGE_KEY = 'markloom_standalone_state_v1';

const DEFAULT_SYNC_CFG: StandaloneSyncConfigFull = {
  provider: 'none',
  autoSyncOnSave: true,
  autoSyncIntervalSec: 60,
  jianguoyun: {
    endpoint: 'https://dav.jianguoyun.com/dav/',
    username: '',
    password: '',
    remoteDir: 'MarkLoom',
  },
  webdav: {
    endpoint: '',
    username: '',
    password: '',
    remoteDir: 'MarkLoom',
  },
};

function randomId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

function parseFrontmatterLite(raw: string): {
  data: Record<string, string | string[]>;
  body: string;
} {
  const norm = raw.replace(/\r\n/g, '\n');
  if (!norm.startsWith('---\n')) return { data: {}, body: raw };
  const endIdx = norm.indexOf('\n---\n', 4);
  if (endIdx === -1) return { data: {}, body: raw };

  const yaml = norm.slice(4, endIdx);
  const body = norm.slice(endIdx + 5);
  const data: Record<string, string | string[]> = {};

  for (const line of yaml.split('\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (!key) continue;
    if (val.startsWith('[') && val.endsWith(']')) {
      data[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      data[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { data, body };
}

function extractHeadingsLite(raw: string): HeadingItem[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out: HeadingItem[] = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```') || line.trim().startsWith('~~~')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (m) {
      out.push({ level: m[1].length, text: m[2], line: i + 1 });
    }
  }
  return out;
}

function extractWikiLinksLite(raw: string): string[] {
  const matches = new Set<string>();
  const re = /\[\[([^\]|\r\n]+)(?:\|[^\]\r\n]+)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m[1]?.trim()) matches.add(m[1].trim());
  }
  return Array.from(matches);
}

function computeSimpleDiff(beforeText: string, afterText: string): LineDiffSummary {
  const a = beforeText ? beforeText.replace(/\r\n/g, '\n').split('\n') : [];
  const b = afterText ? afterText.replace(/\r\n/g, '\n').split('\n') : [];
  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < a.length && i < b.length && a[i] === b[i]) {
      lines.push({ type: 'unchanged', value: a[i] });
    } else {
      if (i < a.length) {
        lines.push({ type: 'removed', value: a[i] });
        removedCount++;
      }
      if (i < b.length) {
        lines.push({ type: 'added', value: b[i] });
        addedCount++;
      }
    }
  }
  return { lines, addedCount, removedCount };
}

function deriveMeta(relPath: string, snap: LocalFileSnapshot, contentHash: string): NoteMeta {
  const { data, body } = parseFrontmatterLite(snap.content);
  const titleFromFm = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : '';
  const h1 = body.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim() ?? '';
  const fileName = relPath.split('/').pop()?.replace(/\.md$/i, '') ?? relPath;
  const tags = Array.isArray(data.tags)
    ? data.tags
    : typeof data.tags === 'string' && data.tags
      ? data.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];

  return {
    path: relPath,
    title: titleFromFm || h1 || fileName,
    tags,
    size: new TextEncoder().encode(snap.content).length,
    updatedAt: snap.updatedAt,
    wordCount: body.trim().length,
    contentHash,
  };
}

function buildTree(notes: NoteMeta[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const n of notes) {
    const parts = n.path.split('/');
    let level = root;
    let acc = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      if (i === parts.length - 1) {
        level.push({ name: part, path: acc, type: 'file', title: n.title });
      } else {
        let dir = level.find((node) => node.type === 'dir' && node.name === part);
        if (!dir) {
          dir = { name: part, path: acc, type: 'dir', children: [] };
          level.push(dir);
        }
        level = dir.children!;
      }
    }
  }
  return root;
}

function createInitialState(): StandaloneRootState {
  const now = new Date().toISOString();
  const wsId = 'mobile-vault';
  const welcomeDoc = [
    '---',
    'title: 欢迎使用 MarkLoom 移动独立工作台',
    'tags: [手机端, 云同步]',
    '---',
    '',
    '# 欢迎使用 MarkLoom 移动独立工作台',
    '',
    '当前处于 **手机独立本地模式** —— 无需电脑开机或同一 Wi-Fi：',
    '',
    '1. 底部 **速记** 可随时零选择丢想法，之后一键认领进项目。',
    '2. 右上角 **云朵图标** 配置坚果云 WebDAV 后，每次编辑保存或移动文档都会自动三向增量同步到同一云盘目录。',
    '3. 点击顶栏连接图标也可随时切换连接到家里的电脑 / 自建团队服务器。',
    '',
  ].join('\n');

  return {
    defaultWorkspaceId: wsId,
    workspaces: {
      [wsId]: {
        meta: {
          id: wsId,
          name: '我的笔记（手机独立）',
          description: '本地独立存储，可配置坚果云/WebDAV 自动跨端增量同步',
          rootDir: 'local://mobile-vault',
          agentPolicy: 'auto_commit',
          members: [],
          createdAt: now,
          updatedAt: now,
        },
        notes: {
          '欢迎使用.md': { content: welcomeDoc, updatedAt: now },
        },
        commits: [],
        syncConfig: structuredClone(DEFAULT_SYNC_CFG),
        syncState: { version: 1, lastSyncAt: '', files: {} },
      },
    },
    ideas: [],
  };
}

function maskStandaloneSyncConfig(cfg: StandaloneSyncConfigFull): MaskedSyncConfig {
  return {
    provider: cfg.provider,
    autoSyncOnSave: cfg.autoSyncOnSave,
    autoSyncIntervalSec: cfg.autoSyncIntervalSec,
    jianguoyun: {
      endpoint: cfg.jianguoyun.endpoint,
      username: cfg.jianguoyun.username,
      hasPassword: Boolean(cfg.jianguoyun.password),
      remoteDir: cfg.jianguoyun.remoteDir,
    },
    webdav: {
      endpoint: cfg.webdav.endpoint,
      username: cfg.webdav.username,
      hasPassword: Boolean(cfg.webdav.password),
      remoteDir: cfg.webdav.remoteDir,
    },
    aliyunpan: {
      oauthProxyUrl: '',
      clientId: '',
      hasClientSecret: false,
      hasAccessToken: false,
      hasRefreshToken: false,
      expiresAt: '',
      driveId: '',
      remoteDir: 'MarkLoom',
    },
  };
}

function toWebDavConfig(cfg: StandaloneSyncConfigFull): BrowserWebDavConfig {
  if (cfg.provider === 'jianguoyun') {
    return { kind: 'jianguoyun', ...cfg.jianguoyun };
  }
  if (cfg.provider === 'webdav') {
    return { kind: 'webdav', ...cfg.webdav };
  }
  throw new Error('手机独立直连模式目前支持「坚果云 WebDAV」或「通用 WebDAV」');
}

const syncStatuses = new Map<string, SyncStatusInfo>();
const syncTimers = new Map<string, ReturnType<typeof setTimeout>>();

function loadState(): StandaloneRootState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StandaloneRootState;
      if (parsed && parsed.workspaces && Object.keys(parsed.workspaces).length > 0) {
        return parsed;
      }
    }
  } catch {
    // 损坏时重建默认状态
  }
  const init = createInitialState();
  saveState(init);
  return init;
}

function saveState(state: StandaloneRootState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function getWorkspaceOrThrow(state: StandaloneRootState, wid?: string): StandaloneWorkspaceData {
  const id = wid || state.defaultWorkspaceId;
  const ws = state.workspaces[id] ?? Object.values(state.workspaces)[0];
  if (!ws) throw new Error('未找到本地工作区');
  return ws;
}

function appendStandaloneCommit(
  ws: StandaloneWorkspaceData,
  input: {
    path: string;
    beforeContent: string | null;
    afterContent: string | null;
    message: string;
    source: string;
  }
): DocCommit {
  const diff = computeSimpleDiff(input.beforeContent ?? '', input.afterContent ?? '');
  const id = randomId('cmt');
  const parentId = ws.commits[0]?.id ?? null;
  const action =
    input.beforeContent === null ? 'create' : input.afterContent === null ? 'delete' : 'update';
  const change = {
    path: input.path,
    action: action as 'create' | 'update' | 'delete',
    beforeHash: null,
    afterHash: null,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
  };
  const commit: DocCommit & { fileDiffs: CommitDetail['fileDiffs'] } = {
    id,
    shortId: id.slice(-7),
    parentId,
    message: input.message,
    author: { id: 'mobile-user', name: '本机用户', type: 'human' },
    source: input.source,
    createdAt: new Date().toISOString(),
    changes: [change],
    fileDiffs: [{ ...change, diff }],
  };
  ws.commits.unshift(commit);
  if (ws.commits.length > 200) ws.commits.length = 200;
  return commit;
}

function scheduleStandaloneAutoSync(wid: string): void {
  const old = syncTimers.get(wid);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => {
    syncTimers.delete(wid);
    const state = loadState();
    const ws = state.workspaces[wid];
    if (!ws || ws.syncConfig.provider === 'none' || !ws.syncConfig.autoSyncOnSave) return;
    void standaloneStore.runSync(wid).catch(() => {});
  }, 2200);
  syncTimers.set(wid, timer);
}

export const standaloneStore = {
  listWorkspaces: () => {
    const state = loadState();
    const workspaces = Object.values(state.workspaces).map((ws) => ({
      ...ws.meta,
      stats: {
        noteCount: Object.keys(ws.notes).length,
        pendingProposals: 0,
        commitCount: ws.commits.length,
        externalChanges: 0,
      },
    }));
    return {
      workspaces,
      defaultWorkspaceId: state.defaultWorkspaceId,
      isSingleVaultMode: false,
      allowExternalPaths: false,
    };
  },

  createWorkspace: (payload: { name: string; description?: string; agentPolicy?: AgentWritePolicy }) => {
    const state = loadState();
    const id = payload.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || randomId('ws');
    const now = new Date().toISOString();
    const finalId = state.workspaces[id] ? randomId(id) : id;
    state.workspaces[finalId] = {
      meta: {
        id: finalId,
        name: payload.name.trim(),
        description: payload.description?.trim() ?? '',
        rootDir: `local://${finalId}`,
        agentPolicy: payload.agentPolicy === 'review' ? 'review' : 'auto_commit',
        members: [],
        createdAt: now,
        updatedAt: now,
      },
      notes: {
        'README.md': {
          content: `# ${payload.name.trim()}\n\n${payload.description?.trim() || '手机本地新建项目空间。'}\n`,
          updatedAt: now,
        },
      },
      commits: [],
      syncConfig: structuredClone(DEFAULT_SYNC_CFG),
      syncState: { version: 1, lastSyncAt: '', files: {} },
    };
    saveState(state);
    return { workspace: state.workspaces[finalId].meta };
  },

  updateWorkspace: (wid: string, patch: { name?: string; description?: string; agentPolicy?: AgentWritePolicy }) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    ws.meta = {
      ...ws.meta,
      name: patch.name?.trim() || ws.meta.name,
      description: patch.description !== undefined ? patch.description.trim() : ws.meta.description,
      agentPolicy: patch.agentPolicy ?? ws.meta.agentPolicy,
      updatedAt: new Date().toISOString(),
    };
    saveState(state);
    return { workspace: ws.meta };
  },

  listNotes: async (params?: { workspaceId?: string; q?: string; tag?: string }) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, params?.workspaceId);
    const notes: NoteMeta[] = [];
    for (const [relPath, snap] of Object.entries(ws.notes)) {
      notes.push(deriveMeta(relPath, snap, await computeSha256Hex(snap.content)));
    }
    notes.sort((a, b) => a.path.localeCompare(b.path, 'zh-Hans-CN'));
    const tags = Array.from(new Set(notes.flatMap((n) => n.tags))).sort();

    let hits: SearchHit[] | null = null;
    const q = params?.q?.trim().toLowerCase() ?? '';
    const tagFilter = params?.tag?.trim().toLowerCase() ?? '';
    if (q || tagFilter) {
      hits = [];
      for (const meta of notes) {
        if (tagFilter && !meta.tags.some((t) => t.toLowerCase() === tagFilter)) continue;
        const content = ws.notes[meta.path]?.content ?? '';
        if (!q) {
          hits.push({ path: meta.path, title: meta.title, tags: meta.tags, matches: [] });
          continue;
        }
        const lines = content.split('\n');
        const matches: Array<{ line: number; text: string }> = [];
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            matches.push({ line: i + 1, text: lines[i].trim().slice(0, 120) });
            if (matches.length >= 6) break;
          }
        }
        if (meta.path.toLowerCase().includes(q) || meta.title.toLowerCase().includes(q) || matches.length > 0) {
          hits.push({ path: meta.path, title: meta.title, tags: meta.tags, matches });
        }
      }
    }

    return { notes, tree: buildTree(notes), tags, hits, workspace: ws.meta };
  },

  readNote: async (relPath: string, wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const snap = ws.notes[relPath];
    if (!snap) throw new Error(`找不到笔记: ${relPath}`);
    const hash = await computeSha256Hex(snap.content);
    const meta = deriveMeta(relPath, snap, hash);
    const { data } = parseFrontmatterLite(snap.content);
    const links = extractWikiLinksLite(snap.content);
    const backlinks: string[] = [];
    const baseNoExt = relPath.replace(/\.md$/i, '').toLowerCase();
    for (const [otherPath, otherSnap] of Object.entries(ws.notes)) {
      if (otherPath === relPath) continue;
      const targets = extractWikiLinksLite(otherSnap.content).map((t) => t.replace(/\.md$/i, '').toLowerCase());
      if (targets.some((t) => t === baseNoExt || t === baseNoExt.split('/').pop())) {
        backlinks.push(otherPath);
      }
    }
    const detail: NoteDetail = {
      ...meta,
      content: snap.content,
      frontmatter: data,
      headings: extractHeadingsLite(snap.content),
      links,
      backlinks,
      contentHash: hash,
    };
    return { note: detail };
  },

  saveNote: async (relPath: string, content: string, wid?: string, commitMessage?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const before = ws.notes[relPath]?.content ?? null;
    const snap: LocalFileSnapshot = { content, updatedAt: new Date().toISOString() };
    ws.notes[relPath] = snap;
    const commit = appendStandaloneCommit(ws, {
      path: relPath,
      beforeContent: before,
      afterContent: content,
      message: commitMessage?.trim() || `${before === null ? '新建笔记' : '编辑更新'} ${relPath}`,
      source: 'web',
    });
    saveState(state);
    scheduleStandaloneAutoSync(ws.meta.id);
    return { meta: deriveMeta(relPath, snap, await computeSha256Hex(content)), commit };
  },

  deleteNote: (relPath: string, wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const before = ws.notes[relPath]?.content ?? null;
    if (before === null) return { deleted: false, commit: null };
    delete ws.notes[relPath];
    const commit = appendStandaloneCommit(ws, {
      path: relPath,
      beforeContent: before,
      afterContent: null,
      message: `删除笔记 ${relPath}`,
      source: 'web',
    });
    saveState(state);
    scheduleStandaloneAutoSync(ws.meta.id);
    return { deleted: true, commit };
  },

  moveNote: async (fromPath: string, toPath: string, wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const snap = ws.notes[fromPath];
    if (!snap) throw new Error(`找不到源笔记: ${fromPath}`);
    if (ws.notes[toPath]) throw new Error(`目标笔记已存在: ${toPath}`);
    delete ws.notes[fromPath];
    ws.notes[toPath] = { content: snap.content, updatedAt: new Date().toISOString() };
    const commit = appendStandaloneCommit(ws, {
      path: toPath,
      beforeContent: null,
      afterContent: snap.content,
      message: `重命名/移动文档：${fromPath} -> ${toPath}`,
      source: 'web',
    });
    saveState(state);
    scheduleStandaloneAutoSync(ws.meta.id);
    return {
      fromPath,
      toPath,
      meta: deriveMeta(toPath, ws.notes[toPath], await computeSha256Hex(snap.content)),
      commit,
    };
  },

  listIdeas: (status: 'open' | 'claimed' | 'all' = 'all') => {
    const state = loadState();
    const totalOpen = state.ideas.filter((i) => i.status === 'open').length;
    const totalClaimed = state.ideas.length - totalOpen;
    const ideas =
      status === 'all' ? state.ideas : state.ideas.filter((i) => i.status === status);
    return { ideas, totalOpen, totalClaimed, nextCursor: null, hasMore: false };
  },

  addIdea: (content: string, source = 'mobile') => {
    const state = loadState();
    const idea: InboxIdea = {
      id: randomId('idea'),
      content: content.trim(),
      author: { id: 'mobile-user', name: '本机用户', type: 'human' },
      source,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    state.ideas.unshift(idea);
    saveState(state);
    return { idea };
  },

  claimIdea: (id: string, payload: { workspaceId: string; mode?: 'append_inbox' | 'create_note'; notePath?: string }) => {
    const state = loadState();
    const idea = state.ideas.find((i) => i.id === id);
    if (!idea) throw new Error('未找到该灵感记录');
    const ws = getWorkspaceOrThrow(state, payload.workspaceId);
    let notePath = 'Inbox.md';
    const before = ws.notes[notePath]?.content ?? null;
    if (payload.mode === 'create_note') {
      const title = idea.content.split('\n')[0].trim().slice(0, 32) || '灵感记录';
      notePath = payload.notePath?.trim() || `ideas/${id.slice(-8)}.md`;
      ws.notes[notePath] = {
        content: `---\ntitle: "${title.replace(/"/g, '\\"')}"\ntags: [灵感立项]\n---\n\n# ${title}\n\n${idea.content}\n`,
        updatedAt: new Date().toISOString(),
      };
    } else {
      const base = before ?? '# Inbox 灵感收件箱\n\n';
      const sep = base.endsWith('\n') ? '' : '\n';
      ws.notes[notePath] = {
        content: `${base}${sep}- [${new Date().toLocaleString('zh-CN')}] ${idea.content}\n`,
        updatedAt: new Date().toISOString(),
      };
    }
    const commit = appendStandaloneCommit(ws, {
      path: notePath,
      beforeContent: before,
      afterContent: ws.notes[notePath].content,
      message: `认领灵感：${idea.content.slice(0, 30)}`,
      source: 'inbox_claim',
    });
    idea.status = 'claimed';
    idea.claimedAt = new Date().toISOString();
    idea.claimedBy = '本机用户';
    idea.claimedWorkspaceId = ws.meta.id;
    idea.claimedWorkspaceName = ws.meta.name;
    idea.claimedNotePath = notePath;
    saveState(state);
    scheduleStandaloneAutoSync(ws.meta.id);
    return { idea, commit, workspaceId: ws.meta.id, notePath };
  },

  deleteIdea: (id: string) => {
    const state = loadState();
    const beforeLen = state.ideas.length;
    state.ideas = state.ideas.filter((i) => i.id !== id);
    saveState(state);
    return { deleted: state.ideas.length < beforeLen };
  },

  listHistory: (wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    return {
      commits: ws.commits.map(({ fileDiffs: _fd, ...c }) => c),
      totalCount: ws.commits.length,
      nextCursor: null,
      hasMore: false,
      headCommitId: ws.commits[0]?.id ?? null,
      externalChangeCount: 0,
    };
  },

  getCommitDetail: (commitId: string, wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const hit = ws.commits.find((c) => c.id === commitId);
    if (!hit) throw new Error('未找到该提交记录');
    return { commit: hit as CommitDetail };
  },

  getSyncConfig: (wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    return { config: maskStandaloneSyncConfig(ws.syncConfig) };
  },

  saveSyncConfig: (
    patch: {
      provider?: SyncProviderKind;
      autoSyncOnSave?: boolean;
      autoSyncIntervalSec?: number;
      jianguoyun?: Record<string, string>;
      webdav?: Record<string, string>;
    },
    wid?: string
  ) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const cur = ws.syncConfig;
    ws.syncConfig = {
      provider: patch.provider ?? cur.provider,
      autoSyncOnSave: patch.autoSyncOnSave ?? cur.autoSyncOnSave,
      autoSyncIntervalSec: patch.autoSyncIntervalSec ?? cur.autoSyncIntervalSec,
      jianguoyun: {
        endpoint: patch.jianguoyun?.endpoint ?? cur.jianguoyun.endpoint,
        username: patch.jianguoyun?.username ?? cur.jianguoyun.username,
        password: patch.jianguoyun?.password || cur.jianguoyun.password,
        remoteDir: patch.jianguoyun?.remoteDir ?? cur.jianguoyun.remoteDir,
      },
      webdav: {
        endpoint: patch.webdav?.endpoint ?? cur.webdav.endpoint,
        username: patch.webdav?.username ?? cur.webdav.username,
        password: patch.webdav?.password || cur.webdav.password,
        remoteDir: patch.webdav?.remoteDir ?? cur.webdav.remoteDir,
      },
    };
    saveState(state);
    return { config: maskStandaloneSyncConfig(ws.syncConfig) };
  },

  getSyncStatus: (wid?: string): SyncStatusInfo => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    return (
      syncStatuses.get(ws.meta.id) ?? {
        syncing: false,
        lastSyncAt: ws.syncState.lastSyncAt || null,
        lastError: null,
        lastSummary: null,
      }
    );
  },

  testSync: async (wid?: string) => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const client = new BrowserWebDavClient(toWebDavConfig(ws.syncConfig));
    return client.testConnection();
  },

  runSync: async (wid?: string): Promise<{ report: SyncReport }> => {
    const state = loadState();
    const ws = getWorkspaceOrThrow(state, wid);
    const id = ws.meta.id;
    const prev = syncStatuses.get(id);
    syncStatuses.set(id, {
      syncing: true,
      lastSyncAt: prev?.lastSyncAt ?? null,
      lastError: null,
      lastSummary: prev?.lastSummary ?? null,
    });

    try {
      const cfg = toWebDavConfig(ws.syncConfig);
      const report = await runBrowserWebDavSync(cfg, {
        getFiles: () => loadState().workspaces[id]?.notes ?? {},
        writeFile: (relPath, content, updatedAt) => {
          const st = loadState();
          const target = st.workspaces[id];
          if (target) {
            target.notes[relPath] = { content, updatedAt };
            saveState(st);
          }
        },
        deleteFile: (relPath) => {
          const st = loadState();
          const target = st.workspaces[id];
          if (target) {
            delete target.notes[relPath];
            saveState(st);
          }
        },
        loadSyncState: () => loadState().workspaces[id]?.syncState ?? { version: 1, lastSyncAt: '', files: {} },
        saveSyncState: (nextSyncState) => {
          const st = loadState();
          const target = st.workspaces[id];
          if (target) {
            target.syncState = nextSyncState;
            saveState(st);
          }
        },
      });
      const summary =
        report.errors.length > 0
          ? `同步异常：${report.errors[0]}`
          : `上传 ${report.uploaded.length} · 下载 ${report.downloaded.length} · 冲突 ${report.conflicts.length}`;
      syncStatuses.set(id, {
        syncing: false,
        lastSyncAt: report.finishedAt,
        lastError: report.errors[0] ?? null,
        lastSummary: summary,
      });
      return { report };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      syncStatuses.set(id, {
        syncing: false,
        lastSyncAt: prev?.lastSyncAt ?? null,
        lastError: msg,
        lastSummary: prev?.lastSummary ?? null,
      });
      throw err;
    }
  },
};
