import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { AliyunPanAdapter } from '../src/sync/adapters/aliyunpan.js';
import { WebDavAdapter } from '../src/sync/adapters/webdav.js';

function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        handler(req, res, Buffer.concat(chunks).toString('utf-8'));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Invalid address');
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

describe('Cloud Adapters (WebDAV & AliyunPan)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn();
    }
  });

  it('WebDavAdapter encodes Chinese paths, handles MKCOL 405, and reads/writes/deletes', async () => {
    const store = new Map<string, string>();
    const dirs = new Set<string>(['/dav/']);
    let sawExpectedAuth = false;

    const srv = await startServer((req, res, body) => {
      if (req.headers.authorization?.startsWith('Basic ')) {
        sawExpectedAuth = true;
      }
      const reqPath = decodeURIComponent((req.url ?? '/').split('?')[0]);

      if (req.method === 'PROPFIND') {
        if (dirs.has(reqPath)) {
          res.writeHead(207);
          res.end('<multistatus/>');
        } else {
          res.writeHead(404);
          res.end();
        }
        return;
      }

      if (req.method === 'MKCOL') {
        if (dirs.has(reqPath)) {
          res.writeHead(405); // 模拟目录已存在返回 405
        } else {
          dirs.add(reqPath);
          res.writeHead(201);
        }
        res.end();
        return;
      }

      if (req.method === 'PUT') {
        store.set(reqPath, body);
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === 'GET') {
        const val = store.get(reqPath);
        if (val === undefined) {
          res.writeHead(404);
          res.end();
        } else {
          res.writeHead(200);
          res.end(val);
        }
        return;
      }

      if (req.method === 'DELETE') {
        store.delete(reqPath);
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(405);
      res.end();
    });
    closers.push(srv.close);

    const adapter = new WebDavAdapter({
      kind: 'jianguoyun',
      endpoint: `${srv.url}/dav/`,
      username: 'dev@jianguoyun.com',
      password: 'app-password',
      remoteDir: 'MarkLoom',
    });

    const conn = await adapter.testConnection();
    expect(conn.ok).toBe(true);
    expect(sawExpectedAuth).toBe(true);

    // 二次写入确保 405 目录已存在兼容
    await adapter.writeFile('中文目录/测试 笔记.md', '# 坚果云测试');
    await adapter.writeFile('中文目录/第二篇.md', '# 第二篇');
    expect(await adapter.readFile('中文目录/测试 笔记.md')).toBe('# 坚果云测试');
    expect(await adapter.readFile('不存在.md')).toBeNull();

    await adapter.deleteFile('中文目录/测试 笔记.md');
    expect(await adapter.readFile('中文目录/测试 笔记.md')).toBeNull();
  });

  it('AliyunPanAdapter handles QR auth, 429 retry, 3-step upload, and trash-before-overwrite', async () => {
    const filesByPath = new Map<string, { id: string; content: string }>();
    let idSeq = 1;
    let createAttempts = 0;
    let trashedIds: string[] = [];

    const srv = await startServer((req, res, body) => {
      const reqUrl = req.url ?? '/';

      // OAuth 代理端点模拟
      if (reqUrl === '/proxy/qrcode' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sid: 'sid-123', qrCodeUrl: 'https://qr.example/123' }));
        return;
      }
      if (reqUrl.startsWith('/proxy/qrcode/status') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'LoginSuccess', authCode: 'auth-xyz' }));
        return;
      }
      if (reqUrl === '/proxy/token' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 7200 }));
        return;
      }

      // 纯文本上传/下载端点需在 JSON.parse 之前处理
      if (reqUrl.startsWith('/upload/') && req.method === 'PUT') {
        const fid = reqUrl.replace('/upload/', '');
        for (const [, entry] of filesByPath.entries()) {
          if (entry.id === fid) {
            entry.content = body;
          }
        }
        res.writeHead(200);
        res.end();
        return;
      }
      if (reqUrl.startsWith('/download/') && req.method === 'GET') {
        const fid = reqUrl.replace('/download/', '');
        for (const entry of filesByPath.values()) {
          if (entry.id === fid) {
            res.writeHead(200);
            res.end(entry.content);
            return;
          }
        }
        res.writeHead(404);
        res.end();
        return;
      }

      // OpenAPI JSON 端点模拟
      const payload = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      if (reqUrl === '/adrive/v1.0/user/getDriveInfo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ default_drive_id: 'drv-001' }));
        return;
      }
      if (reqUrl === '/adrive/v1.0/openFile/get_by_path') {
        const p = String(payload.file_path);
        const found = filesByPath.get(p);
        if (!found) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'NotFound.File' }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ file_id: found.id, type: 'file' }));
        }
        return;
      }
      if (reqUrl === '/adrive/v1.0/openFile/create') {
        createAttempts++;
        // 模拟一次 429 频控，验证自动指数退避重试
        if (createAttempts === 1) {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 'TooManyRequests', message: 'rate limit' }));
          return;
        }
        const newId = `f-${idSeq++}`;
        if (payload.type === 'folder') {
          filesByPath.set('/MarkLoom', { id: newId, content: '' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ file_id: newId }));
        } else {
          filesByPath.set(`/MarkLoom/${String(payload.name)}`, { id: newId, content: '' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              file_id: newId,
              upload_id: `up-${newId}`,
              part_info_list: [{ part_number: 1, upload_url: `${srv.url}/upload/${newId}` }],
            })
          );
        }
        return;
      }
      if (reqUrl === '/adrive/v1.0/openFile/complete') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ file_id: payload.file_id }));
        return;
      }
      if (reqUrl === '/adrive/v1.0/openFile/recyclebin/trash') {
        trashedIds.push(String(payload.file_id));
        for (const [k, v] of filesByPath.entries()) {
          if (v.id === payload.file_id) filesByPath.delete(k);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ async_task_id: 't1' }));
        return;
      }
      if (reqUrl === '/adrive/v1.0/openFile/getDownloadUrl') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ url: `${srv.url}/download/${String(payload.file_id)}` }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
    closers.push(srv.close);

    const adapter = new AliyunPanAdapter({
      config: {
        oauthProxyUrl: `${srv.url}/proxy`,
        clientId: '',
        clientSecret: '',
        accessToken: '',
        refreshToken: '',
        expiresAt: '',
        driveId: '',
        remoteDir: 'MarkLoom',
      },
      apiBaseUrl: srv.url,
      oauthBaseUrl: srv.url,
      sleepImpl: async () => {},
    });

    // 1. 完成扫码授权流程
    const qr = await adapter.requestQrCode();
    expect(qr.sid).toBe('sid-123');
    const poll = await adapter.pollQrCodeStatus(qr.sid);
    expect(poll.authCode).toBe('auth-xyz');
    const tokens = await adapter.exchangeAuthCode(poll.authCode!);
    expect(tokens.accessToken).toBe('tok-1');

    // 2. 写入新文件（包含一次 429 自动重试）
    await adapter.writeFile('hello.md', '# 阿里云盘 V1');
    expect(createAttempts).toBeGreaterThanOrEqual(2);
    expect(await adapter.readFile('hello.md')).toBe('# 阿里云盘 V1');

    // 3. 同名覆盖前先移入回收站，避免冲突报错
    await adapter.writeFile('hello.md', '# 阿里云盘 V2');
    expect(trashedIds.length).toBe(1);
    expect(await adapter.readFile('hello.md')).toBe('# 阿里云盘 V2');
  });
});
