import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { SyncProviderKind, SyncReport } from './types';

export const MANIFEST_FILENAME = '.markloom-manifest.json';

export interface BrowserWebDavConfig {
  kind: Extract<SyncProviderKind, 'jianguoyun' | 'webdav'>;
  endpoint: string;
  username: string;
  password: string;
  remoteDir: string;
}

export interface BrowserManifestEntry {
  hash: string;
  size: number;
  updatedAt: string;
}

export interface BrowserSyncManifest {
  version: 1;
  updatedAt: string;
  files: Record<string, BrowserManifestEntry>;
}

export interface BrowserSyncState {
  version: 1;
  lastSyncAt: string;
  files: Record<string, BrowserManifestEntry>;
}

export interface LocalFileSnapshot {
  content: string;
  updatedAt: string;
}

export interface MobileSyncStorageOps {
  getFiles: () => Record<string, LocalFileSnapshot>;
  writeFile: (relPath: string, content: string, updatedAt: string) => void;
  deleteFile: (relPath: string) => void;
  loadSyncState: () => BrowserSyncState;
  saveSyncState: (state: BrowserSyncState) => void;
}

function toUtf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function toBase64Utf8(text: string): string {
  const bytes = toUtf8Bytes(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export async function computeSha256Hex(content: string): Promise<string> {
  const bytes = toUtf8Bytes(content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const arr = Array.from(new Uint8Array(digest));
  return arr.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function formatConflictStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function buildConflictCopyPath(relPosix: string, date: Date): string {
  const dotIdx = relPosix.lastIndexOf('.');
  const slashIdx = relPosix.lastIndexOf('/');
  const ext = dotIdx > slashIdx ? relPosix.slice(dotIdx) : '';
  const base = ext ? relPosix.slice(0, -ext.length) : relPosix;
  return `${base}.conflict-remote-${formatConflictStamp(date)}${ext || '.md'}`;
}

function isSyncableMarkdownPath(relPosix: string): boolean {
  if (!relPosix || relPosix.includes('..')) return false;
  const parts = relPosix.split('/');
  if (parts.some((p) => p === '.markloom' || p === '.git' || p === 'node_modules' || p.startsWith('.'))) {
    return false;
  }
  return relPosix.toLowerCase().endsWith('.md');
}

function encodeSegments(relPosix: string): string {
  return relPosix
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function httpRequest(options: {
  url: string;
  method: string;
  headers: Record<string, string>;
  data?: string;
}): Promise<{ status: number; data: string }> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      url: options.url,
      method: options.method,
      headers: options.headers,
      data: options.data,
      responseType: 'text',
    });
    const text =
      typeof res.data === 'string'
        ? res.data
        : res.data === undefined || res.data === null
          ? ''
          : JSON.stringify(res.data);
    return { status: res.status, data: text };
  }

  const res = await fetch(options.url, {
    method: options.method,
    headers: options.headers,
    body: options.data,
  });
  const text = await res.text();
  return { status: res.status, data: text };
}

export class BrowserWebDavClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly remoteRootParts: string[];
  private readonly ensuredDirs = new Set<string>();

  constructor(cfg: BrowserWebDavConfig) {
    this.baseUrl = cfg.endpoint.trim().replace(/\/+$/, '');
    if (!this.baseUrl) {
      throw new Error('WebDAV 服务地址不能为空');
    }
    this.authHeader = `Basic ${toBase64Utf8(`${cfg.username}:${cfg.password}`)}`;
    this.remoteRootParts = cfg.remoteDir
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  private buildUrl(relPosix: string): string {
    const cleanRel = relPosix.replace(/^\/+/, '');
    const prefix = this.remoteRootParts.map((s) => encodeURIComponent(s)).join('/');
    const suffix = encodeSegments(cleanRel);
    const joined = [prefix, suffix].filter(Boolean).join('/');
    return joined ? `${this.baseUrl}/${joined}` : this.baseUrl;
  }

  private baseHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Authorization: this.authHeader,
      ...extra,
    };
  }

  private async ensureParentDirs(relPosix: string): Promise<void> {
    const relParts = relPosix.split('/').filter(Boolean);
    relParts.pop();
    const allDirs = [...this.remoteRootParts, ...relParts];
    let acc = '';
    for (const seg of allDirs) {
      acc = acc ? `${acc}/${encodeURIComponent(seg)}` : encodeURIComponent(seg);
      if (this.ensuredDirs.has(acc)) continue;
      const res = await httpRequest({
        url: `${this.baseUrl}/${acc}`,
        method: 'MKCOL',
        headers: this.baseHeaders(),
      });
      if (![200, 201, 204, 301, 405].includes(res.status)) {
        throw new Error(`创建远端目录失败 (${res.status}): ${acc}`);
      }
      this.ensuredDirs.add(acc);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await httpRequest({
        url: `${this.baseUrl}/`,
        method: 'PROPFIND',
        headers: this.baseHeaders({ Depth: '0' }),
      });
      if (res.status >= 200 && res.status < 400) {
        return { ok: true, message: `连接成功（HTTP ${res.status}）` };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `鉴权失败 (${res.status})，请检查账号或应用密码` };
      }
      return { ok: false, message: `远端返回异常状态码: ${res.status}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async readFile(relPath: string): Promise<string | null> {
    const res = await httpRequest({
      url: this.buildUrl(relPath),
      method: 'GET',
      headers: this.baseHeaders(),
    });
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`读取远端文件失败 (${res.status}): ${relPath}`);
    }
    return res.data;
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    await this.ensureParentDirs(relPath);
    const res = await httpRequest({
      url: this.buildUrl(relPath),
      method: 'PUT',
      headers: this.baseHeaders({ 'Content-Type': 'text/markdown; charset=utf-8' }),
      data: content,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`上传文件失败 (${res.status}): ${relPath}`);
    }
  }

  async deleteFile(relPath: string): Promise<void> {
    const res = await httpRequest({
      url: this.buildUrl(relPath),
      method: 'DELETE',
      headers: this.baseHeaders(),
    });
    if (res.status === 404) return;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`删除远端文件失败 (${res.status}): ${relPath}`);
    }
  }
}

/**
 * 手机独立模式下直接与 WebDAV/坚果云执行与电脑端完全一致的三向增量同步。
 */
export async function runBrowserWebDavSync(
  cfg: BrowserWebDavConfig,
  storage: MobileSyncStorageOps
): Promise<SyncReport> {
  const client = new BrowserWebDavClient(cfg);
  const startedAt = new Date().toISOString();
  const uploaded: string[] = [];
  const downloaded: string[] = [];
  const deletedLocal: string[] = [];
  const deletedRemote: string[] = [];
  const conflicts: SyncReport['conflicts'] = [];
  const errors: string[] = [];
  let unchangedCount = 0;

  const localRaw = storage.getFiles();
  const localMap: Record<string, { content: string; entry: BrowserManifestEntry }> = {};
  for (const [relPath, snap] of Object.entries(localRaw)) {
    if (!isSyncableMarkdownPath(relPath)) continue;
    localMap[relPath] = {
      content: snap.content,
      entry: {
        hash: await computeSha256Hex(snap.content),
        size: toUtf8Bytes(snap.content).length,
        updatedAt: snap.updatedAt,
      },
    };
  }

  const baseState = storage.loadSyncState();
  const remoteManifestRaw = await client.readFile(MANIFEST_FILENAME);
  const remoteManifest: BrowserSyncManifest = remoteManifestRaw
    ? (JSON.parse(remoteManifestRaw) as BrowserSyncManifest)
    : { version: 1, updatedAt: '', files: {} };

  const nextRemoteFiles: Record<string, BrowserManifestEntry> = { ...remoteManifest.files };
  const nextBaseFiles: Record<string, BrowserManifestEntry> = {};

  const allPaths = new Set<string>([
    ...Object.keys(localMap),
    ...Object.keys(baseState.files),
    ...Object.keys(remoteManifest.files),
  ]);

  for (const relPath of Array.from(allPaths).sort()) {
    if (!isSyncableMarkdownPath(relPath)) continue;

    const local = localMap[relPath];
    const base = baseState.files[relPath];
    const remote = remoteManifest.files[relPath];

    const localHash = local?.entry.hash ?? null;
    const baseHash = base?.hash ?? null;
    const remoteHash = remote?.hash ?? null;

    try {
      if (localHash === remoteHash) {
        if (local && localHash !== null) {
          nextBaseFiles[relPath] = local.entry;
          nextRemoteFiles[relPath] = remote ?? local.entry;
          unchangedCount++;
        } else {
          delete nextRemoteFiles[relPath];
        }
        continue;
      }

      if (local && baseHash === null && remoteHash === null) {
        await client.writeFile(relPath, local.content);
        nextRemoteFiles[relPath] = local.entry;
        nextBaseFiles[relPath] = local.entry;
        uploaded.push(relPath);
        continue;
      }

      if (!local && baseHash === null && remote && remoteHash !== null) {
        const remoteContent = await client.readFile(relPath);
        if (remoteContent !== null) {
          const now = new Date().toISOString();
          storage.writeFile(relPath, remoteContent, now);
          const entry: BrowserManifestEntry = {
            hash: await computeSha256Hex(remoteContent),
            size: toUtf8Bytes(remoteContent).length,
            updatedAt: now,
          };
          nextBaseFiles[relPath] = entry;
          nextRemoteFiles[relPath] = entry;
          downloaded.push(relPath);
        }
        continue;
      }

      if (local && remote && localHash === baseHash && remoteHash !== baseHash) {
        const remoteContent = await client.readFile(relPath);
        if (remoteContent !== null) {
          const now = new Date().toISOString();
          storage.writeFile(relPath, remoteContent, now);
          const entry: BrowserManifestEntry = {
            hash: await computeSha256Hex(remoteContent),
            size: toUtf8Bytes(remoteContent).length,
            updatedAt: now,
          };
          nextBaseFiles[relPath] = entry;
          nextRemoteFiles[relPath] = entry;
          downloaded.push(relPath);
        }
        continue;
      }

      if (local && remote && remoteHash === baseHash && localHash !== baseHash) {
        await client.writeFile(relPath, local.content);
        nextRemoteFiles[relPath] = local.entry;
        nextBaseFiles[relPath] = local.entry;
        uploaded.push(relPath);
        continue;
      }

      if (!local && baseHash !== null && remoteHash === baseHash) {
        await client.deleteFile(relPath);
        delete nextRemoteFiles[relPath];
        deletedRemote.push(relPath);
        continue;
      }

      if (local && baseHash !== null && localHash === baseHash && remoteHash === null) {
        storage.deleteFile(relPath);
        delete nextRemoteFiles[relPath];
        deletedLocal.push(relPath);
        continue;
      }

      if (!local && remote && baseHash !== null && remoteHash !== baseHash) {
        const remoteContent = await client.readFile(relPath);
        if (remoteContent !== null) {
          const now = new Date().toISOString();
          storage.writeFile(relPath, remoteContent, now);
          const entry: BrowserManifestEntry = {
            hash: await computeSha256Hex(remoteContent),
            size: toUtf8Bytes(remoteContent).length,
            updatedAt: now,
          };
          nextBaseFiles[relPath] = entry;
          nextRemoteFiles[relPath] = entry;
          downloaded.push(relPath);
        }
        continue;
      }

      if (local && remoteHash === null && baseHash !== null && localHash !== baseHash) {
        await client.writeFile(relPath, local.content);
        nextRemoteFiles[relPath] = local.entry;
        nextBaseFiles[relPath] = local.entry;
        uploaded.push(relPath);
        continue;
      }

      if (local && remote && localHash !== remoteHash) {
        const remoteContent = await client.readFile(relPath);
        if (remoteContent !== null) {
          const conflictCopyPath = buildConflictCopyPath(relPath, new Date());
          const now = new Date().toISOString();
          storage.writeFile(conflictCopyPath, remoteContent, now);
          const conflictEntry: BrowserManifestEntry = {
            hash: await computeSha256Hex(remoteContent),
            size: toUtf8Bytes(remoteContent).length,
            updatedAt: now,
          };
          await client.writeFile(conflictCopyPath, remoteContent);
          nextRemoteFiles[conflictCopyPath] = conflictEntry;
          nextBaseFiles[conflictCopyPath] = conflictEntry;

          await client.writeFile(relPath, local.content);
          nextRemoteFiles[relPath] = local.entry;
          nextBaseFiles[relPath] = local.entry;

          conflicts.push({
            path: relPath,
            conflictCopyPath,
            reason: '双端同时修改了同一文件，已保留本地版本并将远端版本另存为冲突副本',
          });
        }
      }
    } catch (err) {
      errors.push(`${relPath}: ${err instanceof Error ? err.message : String(err)}`);
      if (base) nextBaseFiles[relPath] = base;
    }
  }

  const finishedAt = new Date().toISOString();
  const nextManifest: BrowserSyncManifest = {
    version: 1,
    updatedAt: finishedAt,
    files: nextRemoteFiles,
  };
  await client.writeFile(MANIFEST_FILENAME, JSON.stringify(nextManifest, null, 2));

  storage.saveSyncState({
    version: 1,
    lastSyncAt: finishedAt,
    files: nextBaseFiles,
  });

  return {
    provider: cfg.kind,
    startedAt,
    finishedAt,
    uploaded,
    downloaded,
    deletedLocal,
    deletedRemote,
    conflicts,
    unchangedCount,
    errors,
  };
}
