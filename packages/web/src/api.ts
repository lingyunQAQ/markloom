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
  SearchHit,
  ServerDeployMode,
  SyncProviderKind,
  SyncReport,
  TreeNode,
  WorkspaceMember,
  WorkspaceSummary,
} from './types';

const TOKEN_STORAGE_KEY = 'markloom_access_token';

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

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const token = getSavedToken();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};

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
  const base = `${wsPrefix(workspaceId)}/assets/${encodeURIComponent(fileName)}`;
  const token = getSavedToken();
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export const api = {
  health: () =>
    request<{
      ok: boolean;
      name: string;
      version: string;
      mode: ServerDeployMode;
      isSingleVaultMode: boolean;
      vaultName: string;
      defaultWorkspaceId: string;
      authRequired: boolean;
      needsSetup: boolean;
    }>('/api/health'),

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

  me: () => request<{ user: PublicUser | null; mode: ServerDeployMode }>('/api/auth/me'),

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
  listWorkspaces: () =>
    request<{
      workspaces: WorkspaceSummary[];
      defaultWorkspaceId: string;
      isSingleVaultMode: boolean;
      allowExternalPaths: boolean;
    }>('/api/workspaces'),

  createWorkspace: (payload: {
    name: string;
    description?: string;
    externalPath?: string;
    agentPolicy?: AgentWritePolicy;
  }) =>
    request<{ workspace: WorkspaceSummary }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWorkspace: (
    workspaceId: string,
    patch: {
      name?: string;
      description?: string;
      agentPolicy?: AgentWritePolicy;
      members?: WorkspaceMember[];
    }
  ) =>
    request<{ workspace: WorkspaceSummary }>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // 全局随手一记灵感池（无需先选项目，支持游标分页）
  listIdeas: (
    params?:
      | 'open'
      | 'claimed'
      | 'all'
      | { status?: 'open' | 'claimed' | 'all'; limit?: number; cursor?: string }
  ) => {
    const opts = typeof params === 'string' ? { status: params } : (params ?? {});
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

  addIdea: (content: string, source = 'web') =>
    request<{ idea: InboxIdea }>('/api/inbox/ideas', {
      method: 'POST',
      body: JSON.stringify({ content, source }),
    }),

  claimIdea: (
    id: string,
    payload: { workspaceId: string; mode?: 'append_inbox' | 'create_note'; notePath?: string }
  ) =>
    request<{ idea: InboxIdea; commit: DocCommit | null; workspaceId: string; notePath: string }>(
      `/api/inbox/ideas/${encodeURIComponent(id)}/claim`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteIdea: (id: string) =>
    request<{ deleted: boolean }>(`/api/inbox/ideas/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // 工作区作用域笔记操作
  listNotes: (params?: { workspaceId?: string; q?: string; tag?: string }) => {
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

  readNote: (path: string, workspaceId?: string) =>
    request<{ note: NoteDetail }>(
      `${wsPrefix(workspaceId)}/notes/content?path=${encodeURIComponent(path)}`
    ),

  saveNote: (
    path: string,
    content: string,
    options?: {
      workspaceId?: string;
      expectedHash?: string | null;
      force?: boolean;
      commitMessage?: string;
    }
  ) =>
    request<{ meta: NoteMeta; commit: DocCommit | null }>(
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
    ),

  deleteNote: (path: string, workspaceId?: string) =>
    request<{ deleted: boolean; commit: DocCommit | null }>(
      `${wsPrefix(workspaceId)}/notes/content?path=${encodeURIComponent(path)}`,
      {
        method: 'DELETE',
      }
    ),

  moveNote: (fromPath: string, toPath: string, workspaceId?: string) =>
    request<{
      fromPath: string;
      toPath: string;
      meta: NoteMeta;
      commit: DocCommit | null;
    }>(`${wsPrefix(workspaceId)}/notes/move`, {
      method: 'POST',
      body: JSON.stringify({ fromPath, toPath }),
    }),

  uploadImage: async (file: File, workspaceId?: string) => {
    const formData = new FormData();
    formData.append('file', file);
    const token = getSavedToken();
    const headers = new Headers();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const res = await fetch(`${wsPrefix(workspaceId)}/assets/upload`, {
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
  listHistory: (params?: {
    workspaceId?: string;
    authorType?: CommitAuthorType;
    author?: string;
    limit?: number;
    cursor?: string;
  }) => {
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

  getCommitDetail: (commitId: string, workspaceId?: string) =>
    request<{ commit: CommitDetail }>(
      `${wsPrefix(workspaceId)}/history/${encodeURIComponent(commitId)}`
    ),

  rollbackCommit: (commitId: string, workspaceId?: string, note?: string) =>
    request<{ commit: DocCommit }>(
      `${wsPrefix(workspaceId)}/history/${encodeURIComponent(commitId)}/rollback`,
      {
        method: 'POST',
        body: JSON.stringify({ mode: 'before', note }),
      }
    ),

  getExternalChanges: (workspaceId?: string) =>
    request<{ changes: ExternalChangeItem[] }>(
      `${wsPrefix(workspaceId)}/history/external-changes`
    ),

  archiveExternalChanges: (
    workspaceId?: string,
    payload?: { authorName?: string; message?: string }
  ) =>
    request<{ commit: DocCommit | null }>(
      `${wsPrefix(workspaceId)}/history/archive-external`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    ),

  // Agent 变更提案
  listProposals: (status?: 'pending' | 'approved' | 'rejected', workspaceId?: string) =>
    request<{ proposals: ChangeProposal[] }>(
      `${wsPrefix(workspaceId)}/proposals${status ? `?status=${encodeURIComponent(status)}` : ''}`
    ),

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
  ) =>
    request<{ proposal: ChangeProposal }>(`${wsPrefix(workspaceId)}/proposals`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  approveProposal: (id: string, force = false, workspaceId?: string) =>
    request<{ proposal: ChangeProposal; commit: DocCommit | null }>(
      `${wsPrefix(workspaceId)}/proposals/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      }
    ),

  rejectProposal: (id: string, note?: string, workspaceId?: string) =>
    request<{ proposal: ChangeProposal }>(
      `${wsPrefix(workspaceId)}/proposals/${encodeURIComponent(id)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ note }),
      }
    ),

  // 云同步（按工作区隔离）
  getSyncConfig: (workspaceId?: string) =>
    request<{ config: MaskedSyncConfig }>(`${wsPrefix(workspaceId)}/sync/config`),

  saveSyncConfig: (
    patch: {
      provider?: SyncProviderKind;
      jianguoyun?: Record<string, string>;
      webdav?: Record<string, string>;
      aliyunpan?: Record<string, string>;
    },
    workspaceId?: string
  ) =>
    request<{ config: MaskedSyncConfig }>(`${wsPrefix(workspaceId)}/sync/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  testSync: (workspaceId?: string) =>
    request<{ ok: boolean; message: string }>(`${wsPrefix(workspaceId)}/sync/test`, {
      method: 'POST',
    }),

  runSync: (workspaceId?: string) =>
    request<{ report: SyncReport }>(`${wsPrefix(workspaceId)}/sync/run`, {
      method: 'POST',
    }),

  aliyunQrCode: (workspaceId?: string) =>
    request<{ sid: string; qrCodeUrl: string }>(
      `${wsPrefix(workspaceId)}/sync/aliyunpan/qrcode`,
      { method: 'POST' }
    ),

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
    const qs = new URLSearchParams();
    if (params?.workspaceId) qs.set('workspace', params.workspaceId);
    if (params?.agent) qs.set('agent', params.agent);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<McpSnippetResponse>(`/api/mcp/snippet${suffix}`);
  },
};
