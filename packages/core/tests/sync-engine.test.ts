import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemorySyncAdapter } from '../src/sync/adapters/memory.js';
import { maskSyncConfig, saveSyncConfig } from '../src/sync/config.js';
import { SyncEngine } from '../src/sync/engine.js';
import { Vault } from '../src/vault.js';

describe('SyncEngine (3-way manifest sync)', () => {
  let dirA: string;
  let dirB: string;
  let vaultA: Vault;
  let vaultB: Vault;
  let remote: MemorySyncAdapter;

  beforeEach(async () => {
    dirA = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-sync-a-'));
    dirB = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-sync-b-'));
    vaultA = new Vault(dirA);
    vaultB = new Vault(dirB);
    remote = new MemorySyncAdapter();
  });

  afterEach(async () => {
    await fs.rm(dirA, { recursive: true, force: true });
    await fs.rm(dirB, { recursive: true, force: true });
  });

  it('syncs uploads, downloads, deletions across two vaults and never uploads .markloom secrets', async () => {
    // 在 A 端保存敏感同步配置，确保绝不泄露到远端
    const saved = await saveSyncConfig(dirA, {
      provider: 'jianguoyun',
      jianguoyun: {
        endpoint: 'https://dav.jianguoyun.com/dav/',
        username: 'user@example.com',
        password: 'super-secret-app-password',
        remoteDir: 'MarkLoom',
      },
    });
    const masked = maskSyncConfig(saved);
    expect(masked.jianguoyun.hasPassword).toBe(true);
    expect(JSON.stringify(masked)).not.toContain('super-secret-app-password');

    await vaultA.writeNote('note-1.md', '# 笔记 1\n\n来自设备 A');
    await vaultA.writeNote('nested/note-2.md', '# 笔记 2\n\n子目录内容');

    const engineA = new SyncEngine(dirA, remote);
    const engineB = new SyncEngine(dirB, remote);

    const r1 = await engineA.sync();
    expect(r1.uploaded).toEqual(['nested/note-2.md', 'note-1.md']);
    expect(Object.keys(remote.snapshot()).some((k) => k.includes('.markloom/'))).toBe(false);

    // B 端同步拉取
    const r2 = await engineB.sync();
    expect(r2.downloaded).toEqual(['nested/note-2.md', 'note-1.md']);
    expect(await vaultB.readRaw('note-1.md')).toContain('来自设备 A');

    // A 端删除 note-2，修改 note-1
    await vaultA.deleteNote('nested/note-2.md');
    await vaultA.writeNote('note-1.md', '# 笔记 1\n\n设备 A 的更新');
    const r3 = await engineA.sync();
    expect(r3.uploaded).toEqual(['note-1.md']);
    expect(r3.deletedRemote).toEqual(['nested/note-2.md']);

    // B 端同步，应删除本地 note-2 并更新 note-1
    const r4 = await engineB.sync();
    expect(r4.downloaded).toEqual(['note-1.md']);
    expect(r4.deletedLocal).toEqual(['nested/note-2.md']);
    expect(await vaultB.readRaw('nested/note-2.md')).toBeNull();
    expect(await vaultB.readRaw('note-1.md')).toContain('设备 A 的更新');
  });

  it('preserves both versions with a conflict copy when both ends edit concurrently', async () => {
    await vaultA.writeNote('shared.md', '# 初始版本');
    const engineA = new SyncEngine(dirA, remote);
    const engineB = new SyncEngine(dirB, remote);

    await engineA.sync();
    await engineB.sync();

    // 两端同时修改同一文件
    await vaultA.writeNote('shared.md', '# A 端并发修改');
    await vaultB.writeNote('shared.md', '# B 端并发修改');

    await engineA.sync();
    const conflictReport = await engineB.sync();

    expect(conflictReport.conflicts).toHaveLength(1);
    const conflictCopyPath = conflictReport.conflicts[0].conflictCopyPath;
    expect(conflictCopyPath).toMatch(/^shared\.conflict-remote-\d{8}-\d{6}\.md$/);

    // 本地 B 保留，远端 A 另存为冲突副本，零丢失
    expect(await vaultB.readRaw('shared.md')).toBe('# B 端并发修改');
    expect(await vaultB.readRaw(conflictCopyPath)).toBe('# A 端并发修改');
  });
});
