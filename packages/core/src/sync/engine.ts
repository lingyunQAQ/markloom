import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { IGNORED_DIR_NAMES, resolveSafePath } from '../vault.js';
import type {
  ManifestEntry,
  SyncAdapter,
  SyncConflict,
  SyncManifest,
  SyncReport,
  SyncState,
} from './types.js';

export const MANIFEST_FILENAME = '.markloom-manifest.json';

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf-8').digest('hex');
}

function formatConflictStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function buildConflictCopyPath(relPosix: string, date: Date): string {
  const ext = path.posix.extname(relPosix);
  const base = ext ? relPosix.slice(0, -ext.length) : relPosix;
  return `${base}.conflict-remote-${formatConflictStamp(date)}${ext || '.md'}`;
}

function isSyncableMarkdownPath(relPosix: string): boolean {
  if (!relPosix || relPosix.includes('..')) return false;
  const parts = relPosix.split('/');
  if (parts.some((p) => IGNORED_DIR_NAMES.has(p) || p.startsWith('.'))) {
    return false;
  }
  if (relPosix.endsWith('.local.json')) return false;
  return relPosix.toLowerCase().endsWith('.md');
}

export class SyncEngine {
  private readonly vaultRoot: string;
  private readonly adapter: SyncAdapter;
  private readonly statePath: string;

  constructor(vaultRoot: string, adapter: SyncAdapter) {
    this.vaultRoot = path.resolve(vaultRoot);
    this.adapter = adapter;
    this.statePath = path.join(this.vaultRoot, '.markloom', 'sync-state.json');
  }

  private async loadLocalState(): Promise<SyncState> {
    try {
      const raw = await fs.readFile(this.statePath, 'utf-8');
      const parsed = JSON.parse(raw) as SyncState;
      return {
        version: 1,
        lastSyncAt: parsed.lastSyncAt ?? '',
        files: parsed.files ?? {},
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, lastSyncAt: '', files: {} };
      }
      throw err;
    }
  }

  private async saveLocalState(state: SyncState): Promise<void> {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    await fs.writeFile(this.statePath, JSON.stringify(state, null, 2), 'utf-8');
  }

  private async loadRemoteManifest(): Promise<SyncManifest> {
    const raw = await this.adapter.readFile(MANIFEST_FILENAME);
    if (!raw) {
      return { version: 1, updatedAt: '', files: {} };
    }
    const parsed = JSON.parse(raw) as SyncManifest;
    return {
      version: 1,
      updatedAt: parsed.updatedAt ?? '',
      files: parsed.files ?? {},
    };
  }

  private async scanLocalFiles(): Promise<Record<string, { content: string; entry: ManifestEntry }>> {
    const result: Record<string, { content: string; entry: ManifestEntry }> = {};

    const walk = async (dirAbs: string, prefixPosix: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dirAbs, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }

      for (const entry of entries) {
        if (IGNORED_DIR_NAMES.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }
        const relPosix = prefixPosix ? `${prefixPosix}/${entry.name}` : entry.name;
        const absPath = path.join(dirAbs, entry.name);
        if (entry.isDirectory()) {
          await walk(absPath, relPosix);
        } else if (entry.isFile() && isSyncableMarkdownPath(relPosix)) {
          const [content, stat] = await Promise.all([
            fs.readFile(absPath, 'utf-8'),
            fs.stat(absPath),
          ]);
          result[relPosix] = {
            content,
            entry: {
              hash: sha256(content),
              size: Buffer.byteLength(content, 'utf-8'),
              updatedAt: stat.mtime.toISOString(),
            },
          };
        }
      }
    };

    await walk(this.vaultRoot, '');
    return result;
  }

  private async writeLocalSafe(relPosix: string, content: string): Promise<ManifestEntry> {
    const { absPath } = resolveSafePath(this.vaultRoot, relPosix);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, content, 'utf-8');
    const stat = await fs.stat(absPath);
    return {
      hash: sha256(content),
      size: Buffer.byteLength(content, 'utf-8'),
      updatedAt: stat.mtime.toISOString(),
    };
  }

  private async deleteLocalSafe(relPosix: string): Promise<void> {
    const { absPath } = resolveSafePath(this.vaultRoot, relPosix);
    try {
      await fs.unlink(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }

  /**
   * 执行 Manifest 三向增量同步。
   */
  async sync(): Promise<SyncReport> {
    const startedAt = new Date().toISOString();
    const uploaded: string[] = [];
    const downloaded: string[] = [];
    const deletedLocal: string[] = [];
    const deletedRemote: string[] = [];
    const conflicts: SyncConflict[] = [];
    const errors: string[] = [];
    let unchangedCount = 0;

    const [localMap, baseState, remoteManifest] = await Promise.all([
      this.scanLocalFiles(),
      this.loadLocalState(),
      this.loadRemoteManifest(),
    ]);

    const nextRemoteFiles: Record<string, ManifestEntry> = { ...remoteManifest.files };
    const nextBaseFiles: Record<string, ManifestEntry> = {};

    const allPaths = new Set<string>([
      ...Object.keys(localMap),
      ...Object.keys(baseState.files),
      ...Object.keys(remoteManifest.files),
    ]);

    for (const relPath of Array.from(allPaths).sort()) {
      if (!isSyncableMarkdownPath(relPath)) {
        continue;
      }

      const local = localMap[relPath];
      const base = baseState.files[relPath];
      const remote = remoteManifest.files[relPath];

      const localHash = local?.entry.hash ?? null;
      const baseHash = base?.hash ?? null;
      const remoteHash = remote?.hash ?? null;

      try {
        // 1. 两端内容一致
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

        // 2. 仅本地新增
        if (local && baseHash === null && remoteHash === null) {
          await this.adapter.writeFile(relPath, local.content);
          nextRemoteFiles[relPath] = local.entry;
          nextBaseFiles[relPath] = local.entry;
          uploaded.push(relPath);
          continue;
        }

        // 3. 仅远端新增
        if (!local && baseHash === null && remote && remoteHash !== null) {
          const remoteContent = await this.adapter.readFile(relPath);
          if (remoteContent !== null) {
            const written = await this.writeLocalSafe(relPath, remoteContent);
            nextBaseFiles[relPath] = written;
            nextRemoteFiles[relPath] = written;
            downloaded.push(relPath);
          }
          continue;
        }

        // 4. 仅远端修改（本地未动）
        if (local && remote && localHash === baseHash && remoteHash !== baseHash) {
          const remoteContent = await this.adapter.readFile(relPath);
          if (remoteContent !== null) {
            const written = await this.writeLocalSafe(relPath, remoteContent);
            nextBaseFiles[relPath] = written;
            nextRemoteFiles[relPath] = written;
            downloaded.push(relPath);
          }
          continue;
        }

        // 5. 仅本地修改（远端未动）
        if (local && remote && remoteHash === baseHash && localHash !== baseHash) {
          await this.adapter.writeFile(relPath, local.content);
          nextRemoteFiles[relPath] = local.entry;
          nextBaseFiles[relPath] = local.entry;
          uploaded.push(relPath);
          continue;
        }

        // 6. 仅本地删除（远端未动）
        if (!local && baseHash !== null && remoteHash === baseHash) {
          await this.adapter.deleteFile(relPath);
          delete nextRemoteFiles[relPath];
          deletedRemote.push(relPath);
          continue;
        }

        // 7. 仅远端删除（本地未动）
        if (local && baseHash !== null && localHash === baseHash && remoteHash === null) {
          await this.deleteLocalSafe(relPath);
          delete nextRemoteFiles[relPath];
          deletedLocal.push(relPath);
          continue;
        }

        // 8. 本地删了但远端修改了 -> 保护远端新内容，重新拉回本地
        if (!local && remote && baseHash !== null && remoteHash !== baseHash) {
          const remoteContent = await this.adapter.readFile(relPath);
          if (remoteContent !== null) {
            const written = await this.writeLocalSafe(relPath, remoteContent);
            nextBaseFiles[relPath] = written;
            nextRemoteFiles[relPath] = written;
            downloaded.push(relPath);
          }
          continue;
        }

        // 9. 远端删了但本地修改了 -> 保护本地新内容，重新推上远端
        if (local && remoteHash === null && baseHash !== null && localHash !== baseHash) {
          await this.adapter.writeFile(relPath, local.content);
          nextRemoteFiles[relPath] = local.entry;
          nextBaseFiles[relPath] = local.entry;
          uploaded.push(relPath);
          continue;
        }

        // 10. 双端并发修改冲突（localHash !== remoteHash，且各自相对 base 均有改动或同时新建）
        if (local && remote && localHash !== remoteHash) {
          const remoteContent = await this.adapter.readFile(relPath);
          if (remoteContent !== null) {
            const conflictCopyPath = buildConflictCopyPath(relPath, new Date());
            const conflictEntry = await this.writeLocalSafe(conflictCopyPath, remoteContent);
            // 将冲突副本也一并同步到远端，避免下次被误判
            await this.adapter.writeFile(conflictCopyPath, remoteContent);
            nextRemoteFiles[conflictCopyPath] = conflictEntry;
            nextBaseFiles[conflictCopyPath] = conflictEntry;

            // 本地文件保留并作为当前主分支推送
            await this.adapter.writeFile(relPath, local.content);
            nextRemoteFiles[relPath] = local.entry;
            nextBaseFiles[relPath] = local.entry;

            conflicts.push({
              path: relPath,
              conflictCopyPath,
              reason: '双端同时修改了同一文件，已保留本地版本并将远端版本另存为冲突副本',
            });
          }
          continue;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${relPath}: ${msg}`);
        // 出错时尽量维持已有状态
        if (base) nextBaseFiles[relPath] = base;
      }
    }

    const finishedAt = new Date().toISOString();

    // 写回远端 Manifest 与本地快照
    const nextManifest: SyncManifest = {
      version: 1,
      updatedAt: finishedAt,
      files: nextRemoteFiles,
    };
    await this.adapter.writeFile(MANIFEST_FILENAME, JSON.stringify(nextManifest, null, 2));

    await this.saveLocalState({
      version: 1,
      lastSyncAt: finishedAt,
      files: nextBaseFiles,
    });

    return {
      provider: this.adapter.kind,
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
}
