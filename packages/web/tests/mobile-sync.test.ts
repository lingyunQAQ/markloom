import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBrowserWebDavSync, type BrowserWebDavConfig } from '../src/mobile-webdav-sync';
import { standaloneStore } from '../src/standalone-store';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (idx) => Array.from(map.keys())[idx] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, val) => {
      map.set(key, String(val));
    },
  };
}

function createMemoryWebDavServer() {
  const files = new Map<string, string>();
  const prefix = 'https://dav.mock.local/dav/MarkLoom/';

  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();
    const rel = url.startsWith(prefix) ? decodeURIComponent(url.slice(prefix.length)) : '';

    if (method === 'PROPFIND' || method === 'MKCOL') {
      return new Response('', { status: method === 'MKCOL' ? 201 : 207 });
    }
    if (method === 'GET') {
      if (!files.has(rel)) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(files.get(rel)!, { status: 200 });
    }
    if (method === 'PUT') {
      const body = typeof init?.body === 'string' ? init.body : '';
      files.set(rel, body);
      return new Response('', { status: 201 });
    }
    if (method === 'DELETE') {
      files.delete(rel);
      return new Response('', { status: 204 });
    }
    return new Response('Method Not Allowed', { status: 405 });
  };

  return { files, mockFetch };
}

describe('Mobile Standalone Store & Browser WebDAV Sync', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('performs 3-way WebDAV sync: initial upload, remote pull, and conflict preservation', async () => {
    const { files, mockFetch } = createMemoryWebDavServer();
    vi.stubGlobal('fetch', mockFetch);

    const cfg: BrowserWebDavConfig = {
      kind: 'webdav',
      endpoint: 'https://dav.mock.local/dav/',
      username: 'tester',
      password: 'secret',
      remoteDir: 'MarkLoom',
    };

    const localNotes: Record<string, { content: string; updatedAt: string }> = {
      '手机速记.md': { content: '# 手机速记\n\n第一版\n', updatedAt: '2026-12-17T10:00:00.000Z' },
    };
    let syncState = { version: 1, lastSyncAt: '', files: {} };

    const adapter = {
      getFiles: () => localNotes,
      writeFile: (relPath: string, content: string, updatedAt: string) => {
        localNotes[relPath] = { content, updatedAt };
      },
      deleteFile: (relPath: string) => {
        delete localNotes[relPath];
      },
      loadSyncState: () => syncState,
      saveSyncState: (next: typeof syncState) => {
        syncState = next;
      },
    };

    // 1. 首次同步：上传本地文件到 WebDAV 并生成 manifest
    const r1 = await runBrowserWebDavSync(cfg, adapter);
    expect(r1.errors).toEqual([]);
    expect(r1.uploaded).toEqual(['手机速记.md']);
    expect(files.get('手机速记.md')).toContain('第一版');
    expect(files.has('.markloom-manifest.json')).toBe(true);

    // 2. 模拟远端桌面端修改同一篇笔记 AND 新增另一篇文档，同时手机端也修改了同一篇形成冲突
    const manifest = JSON.parse(files.get('.markloom-manifest.json')!);
    const remoteUpdated = '# 手机速记\n\n电脑端改动版本\n';
    const remoteNewDoc = '# 电脑端规划.md\n\n远端新增内容\n';

    const hashBytes = async (text: string) => {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    };

    files.set('手机速记.md', remoteUpdated);
    files.set('电脑端规划.md', remoteNewDoc);
    manifest.files['手机速记.md'] = {
      hash: await hashBytes(remoteUpdated),
      size: remoteUpdated.length,
      updatedAt: '2026-12-17T10:05:00.000Z',
    };
    manifest.files['电脑端规划.md'] = {
      hash: await hashBytes(remoteNewDoc),
      size: remoteNewDoc.length,
      updatedAt: '2026-12-17T10:05:00.000Z',
    };
    files.set('.markloom-manifest.json', JSON.stringify(manifest));

    // 手机本地同步前也改了 手机速记.md
    localNotes['手机速记.md'] = {
      content: '# 手机速记\n\n手机端冲突改动\n',
      updatedAt: '2026-12-17T10:06:00.000Z',
    };

    const r2 = await runBrowserWebDavSync(cfg, adapter);
    expect(r2.errors).toEqual([]);
    expect(r2.downloaded).toContain('电脑端规划.md');
    expect(localNotes['电脑端规划.md'].content).toContain('远端新增内容');
    expect(r2.conflicts).toHaveLength(1);
    expect(localNotes['手机速记.md'].content).toContain('手机端冲突改动');
    expect(localNotes[r2.conflicts[0].conflictCopyPath].content).toContain('电脑端改动版本');
  });

  it('supports standaloneStore workspace notes, commit history, and inbox idea capture/claim', async () => {
    const wsInfo = standaloneStore.listWorkspaces();
    expect(wsInfo.workspaces.length).toBeGreaterThan(0);
    const wid = wsInfo.defaultWorkspaceId;

    const saveRes = await standaloneStore.saveNote(
      'mobile-plan.md',
      '# 移动端开发计划\n\n- 支持离线写作\n',
      wid,
      '创建移动端计划'
    );
    expect(saveRes.meta.path).toBe('mobile-plan.md');
    expect(saveRes.commit?.message).toBe('创建移动端计划');

    const histRes = standaloneStore.listHistory(wid);
    expect(histRes.commits[0]?.message).toBe('创建移动端计划');

    const { idea } = standaloneStore.addIdea('做一个手机桌面快捷随手一记入口', 'mobile');
    expect(standaloneStore.listIdeas('open').totalOpen).toBe(1);

    const claimed = standaloneStore.claimIdea(idea.id, {
      workspaceId: wid,
      mode: 'create_note',
      notePath: 'ideas/quick-widget.md',
    });
    expect(claimed.notePath).toBe('ideas/quick-widget.md');
    expect(standaloneStore.listIdeas('open').totalOpen).toBe(0);

    const readClaimed = await standaloneStore.readNote('ideas/quick-widget.md', wid);
    expect(readClaimed.note.content).toContain('做一个手机桌面快捷随手一记入口');
  });
});
