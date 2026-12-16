import type {
  ChangeProposal,
  MaskedSyncConfig,
  McpSnippetResponse,
  NoteDetail,
  NoteMeta,
  SearchHit,
  SyncProviderKind,
  SyncReport,
  TreeNode,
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
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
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
    throw new ApiError(String(data.error || data.message || `请求失败 (${res.status})`), res.status);
  }
  return data as T;
}

export const api = {
  health: () =>
    request<{ ok: boolean; name: string; version: string; vaultName: string; authRequired: boolean }>(
      '/api/health'
    ),

  listNotes: (params?: { q?: string; tag?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.tag) qs.set('tag', params.tag);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      notes: NoteMeta[];
      tree: TreeNode[];
      tags: string[];
      hits: SearchHit[] | null;
    }>(`/api/notes${suffix}`);
  },

  readNote: (path: string) =>
    request<{ note: NoteDetail }>(`/api/notes/content?path=${encodeURIComponent(path)}`),

  saveNote: (path: string, content: string) =>
    request<{ meta: NoteMeta }>('/api/notes/content', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),

  deleteNote: (path: string) =>
    request<{ deleted: boolean }>(`/api/notes/content?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    }),

  appendInbox: (entry: string, source = 'web') =>
    request<{ meta: NoteMeta }>('/api/inbox', {
      method: 'POST',
      body: JSON.stringify({ entry, source }),
    }),

  listProposals: (status?: 'pending' | 'approved' | 'rejected') =>
    request<{ proposals: ChangeProposal[] }>(
      `/api/proposals${status ? `?status=${encodeURIComponent(status)}` : ''}`
    ),

  createProposal: (payload: {
    targetPath: string;
    operation: 'create' | 'update' | 'patch_section';
    content: string;
    sectionHeading?: string;
    author?: string;
    reason: string;
  }) =>
    request<{ proposal: ChangeProposal }>('/api/proposals', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  approveProposal: (id: string, force = false) =>
    request<{ proposal: ChangeProposal }>(`/api/proposals/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),

  rejectProposal: (id: string, note?: string) =>
    request<{ proposal: ChangeProposal }>(`/api/proposals/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),

  getSyncConfig: () => request<{ config: MaskedSyncConfig }>('/api/sync/config'),

  saveSyncConfig: (patch: {
    provider?: SyncProviderKind;
    jianguoyun?: Record<string, string>;
    webdav?: Record<string, string>;
    aliyunpan?: Record<string, string>;
  }) =>
    request<{ config: MaskedSyncConfig }>('/api/sync/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  testSync: () =>
    request<{ ok: boolean; message: string }>('/api/sync/test', { method: 'POST' }),

  runSync: () =>
    request<{ report: SyncReport }>('/api/sync/run', { method: 'POST' }),

  aliyunQrCode: () =>
    request<{ sid: string; qrCodeUrl: string }>('/api/sync/aliyunpan/qrcode', { method: 'POST' }),

  aliyunPollQr: (sid: string) =>
    request<{ status: string; authCode?: string }>(
      `/api/sync/aliyunpan/qrcode/${encodeURIComponent(sid)}`
    ),

  aliyunExchange: (authCode: string) =>
    request<{ ok: boolean; config: MaskedSyncConfig }>('/api/sync/aliyunpan/exchange', {
      method: 'POST',
      body: JSON.stringify({ authCode }),
    }),

  getMcpSnippet: () => request<McpSnippetResponse>('/api/mcp/snippet'),
};
