import { Capacitor } from '@capacitor/core';
import { standaloneStore } from './standalone-store';
import type {
  AgentWritePolicy,
  ChangeProposal,
  CommitAuthorType,
  CommitDetail,
  DocCommit,
  ExternalChangeItem,
  InboxIdea,
  MaskedSyncConfig,
  McpSnippetResponse,
  NoteDetail,
  NoteMeta,
  PublicUser,
  RuntimeConnectionMode,
  SearchHit,
  ServerDeployMode,
  SyncProviderKind,
  SyncReport,
  SyncStatusInfo,
  TreeNode,
  WorkspaceMember,
  WorkspaceSummary,
} from './types';

const TOKEN_STORAGE_KEY = 'markloom_access_token';
const CONNECTION_MODE_KEY = 'markloom_connection_mode';
const SERVER_URL_KEY = 'markloom_remote_server_url';
const OFFLINE_IDEAS_KEY = 'markloom_offline_ideas';

export interface OfflineIdeaDraft {
  localId: string;
  content: string;
  source: string;
  createdAt: string;
}

export function isCapacitorNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function normalizeServerUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function getSavedServerUrl(): string {
  return normalizeServerUrl(localStorage.getItem(SERVER_URL_KEY) || '');
}

export function setSavedServerUrl(url: string): void {
  const clean = normalizeServerUrl(url);
  if (clean) {
    localStorage.setItem(SERVER_URL_KEY, clean);
  } else {
    localStorage.removeItem(SERVER_URL_KEY);
  }
}

export function getRuntimeConnectionMode(): RuntimeConnectionMode {
  const saved = localStorage.getItem(CONNECTION_MODE_KEY);
  if (saved === 'standalone' || saved === 'remote-server' || saved === 'same-origin') {
    return saved;
  }
  // 原生 APK 安装后默认进入手机独立模式（已有服务器地址则连服务器）
  if (isCapacitorNative()) {
    return getSavedServerUrl() ? 'remote-server' : 'standalone';
  }
  return 'same-origin';
}

export function setRuntimeConnectionMode(mode: RuntimeConnectionMode): void {
  localStorage.setItem(CONNECTION_MODE_KEY, mode);
}

export function isStandaloneMode(): boolean {
  return getRuntimeConnectionMode() === 'standalone';
}

export function getOfflineIdeas(): OfflineIdeaDraft[] {
  try {
    const raw = localStorage.getItem(OFFLINE_IDEAS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineIdeaDraft[]) : [];
  } catch {
    return [];
  }
}

function saveOfflineIdeas(list: OfflineIdeaDraft[]): void {
  if (list.length === 0) {
    localStorage.removeItem(OFFLINE_IDEAS_KEY);
  } else {
    localStorage.setItem(OFFLINE_IDEAS_KEY, JSON.stringify(list));
  }
}

export function enqueueOfflineIdea(content: string, source = 'mobile-offline'): OfflineIdeaDraft {
  const draft: OfflineIdeaDraft = {
    localId: `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    content: content.trim(),
    source,
    createdAt: new Date().toISOString(),
  };
  const next = [draft, ...getOfflineIdeas()];
  saveOfflineIdeas(next);
  return draft;
}

export function getSavedToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setSavedToken(token: string): void {
  if (token.trim()) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiError extends Error {
  status: number;
  data?: Record<string, unknown>;
  constructor(message: string, status: number, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (getRuntimeConnectionMode() === 'remote-server') {
    const base = getSavedServerUrl();
    if (!base) {
      throw new ApiError('请先在连接设置中填写电脑或团队服务器地址', 0);
    }
    return `${base}${url.startsWith('/') ? url : `/${url}`}`;
  }
  return url;
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const targetUrl = resolveApiUrl(url);
  const token = getSavedToken();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(targetUrl, { ...init, headers });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ApiError(`无法连接服务器（${detail}）`, 0);
  }

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { message: text.slice(0, 200) };
    }
  }

  if (!res.ok) {
    throw new ApiError(
      String(data.error || data.message || `请求失败 (${res.status})`),
      res.status,
      data
    );
  }
  return data as T;
}

function wsPrefix(workspaceId?: string): string {
  return workspaceId ? `/api/w/${encodeURIComponent(workspaceId)}` : '/api';
}

export function buildAssetUrl(relAssetPath: string, workspaceId?: string): string {
  const clean = relAssetPath.replace(/^\.\//, '').replace(/^\/+/, '');
  const fileName = clean.startsWith('assets/') ? clean.slice('assets/'.length) : clean;
  const path = `${wsPrefix(workspaceId)}/assets/${encodeURIComponent(fileName)}`;
  const base = getRuntimeConnectionMode() === 'remote-server' && getSavedServerUrl()
    ? `${getSavedServerUrl()}${path}`
    : path;
  const token = getSavedToken();
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export async function testRemoteServerHealth(serverUrl: string): Promise<{
  ok: boolean;
  version: string;
  mode: ServerDeployMode;
  vaultName: string;
  latencyMs: number;
}> {
  const clean = normalizeServerUrl(serverUrl);
  if (!clean) throw new ApiError('请输入服务器地址', 0);
  const start = performance.now();
  const data = await request<{
    ok: boolean;
    version: string;
    mode: ServerDeployMode;
    vaultName: string;
  }>(`${clean}/api/health`);
  return {
    ok: Boolean(data.ok),
    version: data.version,
    mode: data.mode,
    vaultName: data.vaultName,
    latencyMs: Math.round(performance.now() - start),
  };
}

export async function flushOfflineIdeas(): Promise<number> {
  if (isStandaloneMode()) return 0;
  const pending = getOfflineIdeas();
  if (pending.length === 0) return 0;
  const remaining: OfflineIdeaDraft[] = [];
  let flushed = 0;
  // 按创建时间从早到晚依次补传
  for (const item of [...pending].reverse()) {
    try {
      await request<{ idea: InboxIdea }>('/api/inbox/ideas', {
        method: 'POST',
        body: JSON.stringify({ content: item.content, source: item.source }),
      });
      flushed += 1;
    } catch {
      remaining.unshift(item);
    }
  }
  saveOfflineIdeas(remaining);
  return flushed;
}

export const api = {
  health: async () => {
    if (isStandaloneMode()) {
      const wsInfo = standaloneStore.listWorkspaces();
      return {
        ok: true,
        name: 'MarkLoom Mobile',
        version: '0.3.0',
        mode: 'local' as ServerDeployMode,
        isSingleVaultMode: false,
        vaultName: '手机独立本地库',
        defaultWorkspaceId: wsInfo.defaultWorkspaceId,
        authRequired: false,
        needsSetup: false,
      };
    }
    return request<{
      ok: boolean;
      name: string;
      version: string;
      mode: ServerDeployMode;
      isSingleVaultMode: boolean;
      vaultName: string;
      defaultWorkspaceId: string;
      authRequired: boolean;
      needsSetup: boolean;
    }>('/api/health');
  },

  // 认证与账号
  setupAdmin: (payload: { username: string; displayName?: string; password: string }) =>
    request<{ user: PublicUser; token: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { username: string; password: string }) =>
    request<{ user: PublicUser; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: async () => {
    if (isStandaloneMode()) {
      return { user: null, mode: 'local' as ServerDeployMode };
    }
    return request<{ user: PublicUser | null; mode: ServerDeployMode }>('/api/auth/me');
  },

  listUsers: () => request<{ users: PublicUser[] }>('/api/users'),

  createUser: (payload: {
    username: string;
    displayName?: string;
    password: string;
    isAdmin?: boolean;
  }) =>
    request<{ user: PublicUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // 多项目工作区
  listWorkspaces: async () => {
    if (isStandaloneMode()) {
      return standaloneStore.listWorkspaces();
    }
    return request<{
      workspaces: WorkspaceSummary[];
      defaultWorkspaceId: string;
      isSingleVaultMode: boolean;
      allowExternalPaths: boolean;
    }>('/api/workspaces');
  },

  createWorkspace: async (payload: {
    name: string;
    description?: string;
    externalPath?: string;
    agentPolicy?: AgentWritePolicy;
  }) => {
    if (isStandaloneMode()) {
      return standaloneStore.createWorkspace(payload);
    }
    return request<{ workspace: WorkspaceSummary }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateWorkspace: async (
    workspaceId: string,
    patch: {
      name?: string;
      description?: string;
      agentPolicy?: AgentWritePolicy;
      members?: WorkspaceMember[];
    }
  ) => {
    if (isStandaloneMode()) {
      return standaloneStore.updateWorkspace(workspaceId, patch);
    }
    return request<{ workspace: WorkspaceSummary }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
  },

  // 全局随手一记灵感池（无需先选项目，支持游标分页与断网暂存）
  listIdeas: async (
    params?:
      | 'open'
      | 'claimed'
      | 'all'
      | { status?: 'open' | 'claimed' | 'all'; limit?: number; cursor?: string }
  ) => {
    const opts = typeof params === 'string' ? { status: params } : (params ?? {});
    if (isStandaloneMode()) {
      return standaloneStore.listIdeas(opts.status ?? 'all');
    }
    const qs = new URLSearchParams();
    qs.set('status', opts.status ?? 'all');
    if (opts.limit) qs.set('limit', String(opts.limit));
    if (opts.cursor) qs.set('cursor', opts.cursor);
    return request<{
      ideas: InboxIdea[];
      totalOpen: number;
      totalClaimed: number;
      nextCursor: string | null;
      hasMore: boolean;
    }>(`/api/inbox/ideas?${qs.toString()}`);
  },

  addIdea: async (
    content: string,
    source = 'web'
  ): Promise<{ idea: InboxIdea; queuedOffline?: boolean }> => {
    if (isStandaloneMode()) {
      return standaloneStore.addIdea(content, source);
    }
    try {
      return await request<{ idea: InboxIdea }>('/api/inbox/ideas', {
        method: 'POST',
        body: JSON.stringify({ content, source }),
      });
    } catch (err) {
      // 网络断开时自动存入手机离线灵感队列，恢复联网后自动同步
      if (err instanceof ApiError && err.status === 0) {
        const draft = enqueueOfflineIdea(content, source);
        return {
          queuedOffline: true,
          idea: {
            id: draft.localId,
            content: draft.content,
            author: { id: 'offline', name: '离线暂存（联网自动同步）', type: 'human' },
            source: draft.source,
            status: 'open',
            createdAt: draft.createdAt,
          },
        };
      }
      throw err;
    }
  },

  claimIdea: async (
    id: string,
    payload: { workspaceId: string; mode?: 'append_inbox' | 'create_note'; notePath?: string }
  ) => {
    if (isStandaloneMode()) {
      return standaloneStore.claimIdea(id, payload);
    }
    return request<{
      idea: InboxIdea;
      commit: DocCommit | null;
      workspaceId: string;
      notePath: string;
    }>(`/api/inbox/ideas/${encodeURIComponent(id)}/claim`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteIdea: async (id: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.deleteIdea(id);
    }
    return request<{ deleted: boolean }>(`/api/inbox/ideas/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // 工作区作用域笔记操作
  listNotes: async (params?: { workspaceId?: string; q?: string; tag?: string }) => {
    if (isStandaloneMode()) {
      return standaloneStore.listNotes(params);
    }
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.tag) qs.set('tag', params.tag);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      notes: NoteMeta[];
      tree: TreeNode[];
      tags: string[];
      hits: SearchHit[] | null;
      workspace: WorkspaceSummary;
    }>(`${wsPrefix(params?.workspaceId)}/notes${suffix}`);
  },

  readNote: async (path: string, workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.readNote(path, workspaceId);
    }
    return request<{ note: NoteDetail }>(
      `${wsPrefix(workspaceId)}/notes/content?path=${encodeURIComponent(path)}`
    );
  },

  saveNote: async (
    path: string,
    content: string,
    options?: {
      workspaceId?: string;
      expectedHash?: string | null;
      force?: boolean;
      commitMessage?: string;
    }
  ) => {
    if (isStandaloneMode()) {
      return standaloneStore.saveNote(
        path,
        content,
        options?.workspaceId,
        options?.commitMessage
      );
    }
    return request<{ meta: NoteMeta; commit: DocCommit | null }>(
      `${wsPrefix(options?.workspaceId)}/notes/content`,
      {
        method: 'PUT',
        body: JSON.stringify({
          path,
          content,
          expectedHash: options?.expectedHash,
          force: options?.force,
          commitMessage: options?.commitMessage,
        }),
      }
    );
  },

  deleteNote: async (path: string, workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.deleteNote(path, workspaceId);
    }
    return request<{ deleted: boolean; commit: DocCommit | null }>(
      `${wsPrefix(workspaceId)}/notes/content?path=${encodeURIComponent(path)}`,
      {
        method: 'DELETE',
      }
    );
  },

  moveNote: async (fromPath: string, toPath: string, workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.moveNote(fromPath, toPath, workspaceId);
    }
    return request<{
      fromPath: string;
      toPath: string;
      meta: NoteMeta;
      commit: DocCommit | null;
    }>(`${wsPrefix(workspaceId)}/notes/move`, {
      method: 'POST',
      body: JSON.stringify({ fromPath, toPath }),
    });
  },

  uploadImage: async (file: File, workspaceId?: string) => {
    if (isStandaloneMode()) {
      throw new ApiError('手机独立本地模式暂不支持本地图床上传，请切换到服务器模式或插入网络图片链接', 400);
    }
    const formData = new FormData();
    formData.append('file', file);
    const token = getSavedToken();
    const headers = new Headers();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const targetUrl = resolveApiUrl(`${wsPrefix(workspaceId)}/assets/upload`);
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: formData,
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new ApiError(
        String(data.error || data.message || `图片上传失败 (${res.status})`),
        res.status,
        data
      );
    }
    return data as {
      relPath: string;
      fileName: string;
      size: number;
      mimeType: string;
      markdown: string;
    };
  },

  // 提交历史与回滚（支持尾部游标分页）
  listHistory: async (params?: {
    workspaceId?: string;
    authorType?: CommitAuthorType;
    author?: string;
    limit?: number;
    cursor?: string;
  }) => {
    if (isStandaloneMode()) {
      return standaloneStore.listHistory(params?.workspaceId);
    }
    const qs = new URLSearchParams();
    if (params?.authorType) qs.set('authorType', params.authorType);
    if (params?.author) qs.set('author', params.author);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.cursor) qs.set('cursor', params.cursor);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      commits: DocCommit[];
      totalCount: number;
      nextCursor: string | null;
      hasMore: boolean;
      headCommitId: string | null;
      externalChangeCount: number;
    }>(`${wsPrefix(params?.workspaceId)}/history${suffix}`);
  },

  getCommitDetail: async (commitId: string, workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.getCommitDetail(commitId, workspaceId);
    }
    return request<{ commit: CommitDetail }>(
      `${wsPrefix(workspaceId)}/history/${encodeURIComponent(commitId)}`
    );
  },

  rollbackCommit: (commitId: string, workspaceId?: string, note?: string) => {
    if (isStandaloneMode()) {
      return Promise.reject(new ApiError('手机独立本地模式暂不支持提交回滚', 400));
    }
    return request<{ commit: DocCommit }>(
      `${wsPrefix(workspaceId)}/history/${encodeURIComponent(commitId)}/rollback`,
      {
        method: 'POST',
        body: JSON.stringify({ mode: 'before', note }),
      }
    );
  },

  getExternalChanges: (workspaceId?: string) => {
    if (isStandaloneMode()) {
      return Promise.resolve({ changes: [] as ExternalChangeItem[] });
    }
    return request<{ changes: ExternalChangeItem[] }>(
      `${wsPrefix(workspaceId)}/history/external-changes`
    );
  },

  archiveExternalChanges: (
    workspaceId?: string,
    payload?: { authorName?: string; message?: string }
  ) => {
    if (isStandaloneMode()) {
      return Promise.resolve({ commit: null });
    }
    return request<{ commit: DocCommit | null }>(
      `${wsPrefix(workspaceId)}/history/archive-external`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  // Agent 变更提案
  listProposals: (status?: 'pending' | 'approved' | 'rejected', workspaceId?: string) => {
    if (isStandaloneMode()) {
      return Promise.resolve({ proposals: [] as ChangeProposal[] });
    }
    return request<{ proposals: ChangeProposal[] }>(
      `${wsPrefix(workspaceId)}/proposals${status ? `?status=${encodeURIComponent(status)}` : ''}`
    );
  },

  createProposal: (
    payload: {
      targetPath: string;
      operation: 'create' | 'update' | 'patch_section';
      content: string;
      sectionHeading?: string;
      author?: string;
      reason: string;
    },
    workspaceId?: string
  ) => {
    if (isStandaloneMode()) {
      return Promise.reject(new ApiError('手机独立模式不支持 Agent 提案，请连入桌面或团队服务器', 400));
    }
    return request<{ proposal: ChangeProposal }>(`${wsPrefix(workspaceId)}/proposals`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  approveProposal: (id: string, force = false, workspaceId?: string) => {
    if (isStandaloneMode()) {
      return Promise.reject(new ApiError('手机独立模式不支持审阅提案', 400));
    }
    return request<{ proposal: ChangeProposal; commit: DocCommit | null }>(
      `${wsPrefix(workspaceId)}/proposals/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      }
    );
  },

  rejectProposal: (id: string, note?: string, workspaceId?: string) => {
    if (isStandaloneMode()) {
      return Promise.reject(new ApiError('手机独立模式不支持审阅提案', 400));
    }
    return request<{ proposal: ChangeProposal }>(
      `${wsPrefix(workspaceId)}/proposals/${encodeURIComponent(id)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ note }),
      }
    );
  },

  // 云同步（按工作区隔离 + 自动同步状态）
  getSyncConfig: async (workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.getSyncConfig(workspaceId);
    }
    return request<{ config: MaskedSyncConfig }>(`${wsPrefix(workspaceId)}/sync/config`);
  },

  saveSyncConfig: async (
    patch: {
      provider?: SyncProviderKind;
      autoSyncOnSave?: boolean;
      autoSyncIntervalSec?: number;
      jianguoyun?: Record<string, string>;
      webdav?: Record<string, string>;
      aliyunpan?: Record<string, string>;
    },
    workspaceId?: string
  ) => {
    if (isStandaloneMode()) {
      return standaloneStore.saveSyncConfig(patch, workspaceId);
    }
    return request<{ config: MaskedSyncConfig }>(`${wsPrefix(workspaceId)}/sync/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  getSyncStatus: async (workspaceId?: string) => {
    if (isStandaloneMode()) {
      return { status: standaloneStore.getSyncStatus(workspaceId) };
    }
    return request<{ status: SyncStatusInfo }>(`${wsPrefix(workspaceId)}/sync/status`);
  },

  testSync: async (workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.testSync(workspaceId);
    }
    return request<{ ok: boolean; message: string }>(`${wsPrefix(workspaceId)}/sync/test`, {
      method: 'POST',
    });
  },

  runSync: async (workspaceId?: string) => {
    if (isStandaloneMode()) {
      return standaloneStore.runSync(workspaceId);
    }
    return request<{ report: SyncReport }>(`${wsPrefix(workspaceId)}/sync/run`, {
      method: 'POST',
    });
  },

  aliyunQrCode: (workspaceId?: string) => {
    if (isStandaloneMode()) {
      return Promise.reject(new ApiError('手机独立模式请使用坚果云 / WebDAV；阿里云盘请连接桌面或服务器端', 400));
    }
    return request<{ sid: string; qrCodeUrl: string }>(
      `${wsPrefix(workspaceId)}/sync/aliyunpan/qrcode`,
      { method: 'POST' }
    );
  },

  aliyunPollQr: (sid: string, workspaceId?: string) =>
    request<{ status: string; authCode?: string }>(
      `${wsPrefix(workspaceId)}/sync/aliyunpan/qrcode/${encodeURIComponent(sid)}`
    ),

  aliyunExchange: (authCode: string, workspaceId?: string) =>
    request<{ ok: boolean; config: MaskedSyncConfig }>(
      `${wsPrefix(workspaceId)}/sync/aliyunpan/exchange`,
      {
        method: 'POST',
        body: JSON.stringify({ authCode }),
      }
    ),

  getMcpSnippet: (params?: { workspaceId?: string; agent?: string }) => {
    if (isStandaloneMode()) {
      return Promise.reject(new ApiError('手机独立模式无法在手机本地托管 MCP 进程，请连接电脑端查看接入配置', 400));
    }
    const qs = new URLSearchParams();
    if (params?.workspaceId) qs.set('workspace', params.workspaceId);
    if (params?.agent) qs.set('agent', params.agent);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<McpSnippetResponse>(`/api/mcp/snippet${suffix}`);
  },
};
