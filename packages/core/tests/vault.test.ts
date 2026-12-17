import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveSafePath, Vault } from '../src/vault.js';

describe('Vault & resolveSafePath', () => {
  let tmpDir: string;
  let vault: Vault;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-vault-'));
    vault = new Vault(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('blocks path traversal and reserved internal directories', () => {
    expect(() => resolveSafePath(tmpDir, '../secret.md')).toThrow();
    expect(() => resolveSafePath(tmpDir, 'notes/../../etc/passwd')).toThrow();
    expect(() => resolveSafePath(tmpDir, '/abs/path.md')).toThrow();
    expect(() => resolveSafePath(tmpDir, 'C:\\Windows\\win.ini')).toThrow();
    expect(() => resolveSafePath(tmpDir, '.markloom/sync-config.local.json')).toThrow();
    expect(() => resolveSafePath(tmpDir, '.git/config')).toThrow();
  });

  it('reads, writes, deletes notes and computes backlinks & search hits', async () => {
    await vault.writeNote('alpha.md', '---\ntitle: Alpha\ntags: [核心]\n---\n\n# Alpha\n\n引用了 [[beta]]');
    await vault.writeNote('sub/beta.md', '---\ntitle: Beta\ntags: [测试]\n---\n\n# Beta\n\n目标内容');

    const list = await vault.listNotes();
    expect(list.map((n) => n.path)).toEqual(['alpha.md', 'sub/beta.md']);

    const betaDetail = await vault.readNote('sub/beta.md');
    expect(betaDetail.backlinks).toEqual(['alpha.md']);

    const hits = await vault.searchNotes({ query: '目标内容' });
    expect(hits).toHaveLength(1);
    expect(hits[0].path).toBe('sub/beta.md');

    const tagHits = await vault.searchNotes({ tag: '核心' });
    expect(tagHits).toHaveLength(1);
    expect(tagHits[0].path).toBe('alpha.md');

    await vault.appendInbox('地铁突发奇想', 'mobile');
    const inbox = await vault.readRaw('Inbox.md');
    expect(inbox).toContain('`(mobile)` 地铁突发奇想');

    const deleted = await vault.deleteNote('alpha.md');
    expect(deleted).toBe(true);
    expect(await vault.readRaw('alpha.md')).toBeNull();
  });

  it('renames/moves notes safely and saves/reads whitelisted image assets', async () => {
    await vault.writeNote('draft.md', '# 草稿\n\n待归档内容\n');
    await vault.writeNote('existing.md', '# 已存在\n');

    await expect(vault.renameNote('draft.md', 'existing.md')).rejects.toThrow(/已存在/);
    await expect(vault.renameNote('draft.md', '../escape.md')).rejects.toThrow();

    const moved = await vault.renameNote('draft.md', 'archive/final.md');
    expect(moved.fromPath).toBe('draft.md');
    expect(moved.toPath).toBe('archive/final.md');
    expect(await vault.readRaw('draft.md')).toBeNull();
    expect(await vault.readRaw('archive/final.md')).toContain('待归档内容');

    // 图片上传安全校验：拒绝 SVG XSS 与空文件，允许 PNG
    await expect(
      vault.saveImageAsset({
        buffer: Buffer.from('<svg onload="alert(1)"/>'),
        originalName: 'evil.svg',
        mimeType: 'image/svg+xml',
      })
    ).rejects.toThrow(/仅支持上传/);

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const savedImg = await vault.saveImageAsset({
      buffer: pngHeader,
      originalName: 'screenshot.png',
      mimeType: 'image/png',
    });
    expect(savedImg.relPath.startsWith('assets/')).toBe(true);

    const readBack = await vault.readAsset(savedImg.relPath);
    expect(readBack?.mimeType).toBe('image/png');
    expect(readBack?.buffer.equals(pngHeader)).toBe(true);

    await expect(vault.readAsset('../secret.png')).rejects.toThrow();
    await expect(vault.readAsset('notes/not-asset.png')).rejects.toThrow();
  });
});
