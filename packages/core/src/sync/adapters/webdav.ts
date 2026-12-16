import type { SyncAdapter, SyncProviderKind } from '../types.js';

export interface WebDavAdapterOptions {
  kind: 'jianguoyun' | 'webdav';
  endpoint: string;
  username: string;
  password: string;
  remoteDir: string;
  fetchImpl?: typeof fetch;
}

export class WebDavAdapter implements SyncAdapter {
  readonly kind: SyncProviderKind;
  readonly name: string;
  private readonly baseUrl: string;
  private readonly remoteSegments: string[];
  private readonly authHeader: string;
  private readonly fetchFn: typeof fetch;
  private readonly ensuredDirs = new Set<string>();

  constructor(options: WebDavAdapterOptions) {
    this.kind = options.kind;
    this.name = options.kind === 'jianguoyun' ? '坚果云 WebDAV' : '通用 WebDAV';
    this.baseUrl = options.endpoint.trim().replace(/\/+$/, '');
    this.remoteSegments = options.remoteDir
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    const token = Buffer.from(`${options.username}:${options.password}`, 'utf-8').toString('base64');
    this.authHeader = `Basic ${token}`;
    this.fetchFn = options.fetchImpl ?? fetch;
  }

  private buildUrl(segments: string[], trailingSlash = false): string {
    const encoded = segments.map((s) => encodeURIComponent(s)).join('/');
    const full = encoded ? `${this.baseUrl}/${encoded}` : this.baseUrl;
    return trailingSlash ? `${full}/` : full;
  }

  private resolveSegments(relPath: string): string[] {
    const fileSegs = relPath
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    return [...this.remoteSegments, ...fileSegs];
  }

  private async ensureDirSegments(dirSegments: string[]): Promise<void> {
    let acc: string[] = [];
    for (const seg of dirSegments) {
      acc = [...acc, seg];
      const key = acc.join('/');
      if (this.ensuredDirs.has(key)) {
        continue;
      }
      const url = this.buildUrl(acc, true);
      const res = await this.fetchFn(url, {
        method: 'MKCOL',
        headers: { Authorization: this.authHeader },
      });
      // 201 创建成功，405/301/200/204 表示目录已存在
      if ([200, 201, 204, 301, 405].includes(res.status)) {
        this.ensuredDirs.add(key);
        continue;
      }
      throw new Error(`WebDAV MKCOL 失败 (${res.status} ${res.statusText}): ${url}`);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    if (!this.baseUrl) {
      return { ok: false, message: 'WebDAV 服务地址不能为空' };
    }
    const targetUrl = this.buildUrl(this.remoteSegments, this.remoteSegments.length > 0);
    const res = await this.fetchFn(targetUrl, {
      method: 'PROPFIND',
      headers: {
        Authorization: this.authHeader,
        Depth: '0',
      },
    });

    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: '认证失败，请检查账号或应用专用密码（401/403）' };
    }
    if (res.status === 404) {
      await this.ensureDirSegments(this.remoteSegments);
      return { ok: true, message: '连接成功，已自动创建远端同步目录' };
    }
    if (res.ok || res.status === 207) {
      return { ok: true, message: `${this.name} 连接正常` };
    }
    return { ok: false, message: `连接异常: HTTP ${res.status} ${res.statusText}` };
  }

  async readFile(relPath: string): Promise<string | null> {
    const url = this.buildUrl(this.resolveSegments(relPath));
    const res = await this.fetchFn(url, {
      method: 'GET',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`WebDAV 读取失败 (${res.status}): ${relPath}`);
    }
    return res.text();
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const fullSegs = this.resolveSegments(relPath);
    const dirSegs = fullSegs.slice(0, -1);
    if (dirSegs.length > 0) {
      await this.ensureDirSegments(dirSegs);
    }

    const url = this.buildUrl(fullSegs);
    const res = await this.fetchFn(url, {
      method: 'PUT',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'text/markdown; charset=utf-8',
      },
      body: content,
    });
    if (!res.ok) {
      throw new Error(`WebDAV 写入失败 (${res.status}): ${relPath}`);
    }
  }

  async deleteFile(relPath: string): Promise<void> {
    const url = this.buildUrl(this.resolveSegments(relPath));
    const res = await this.fetchFn(url, {
      method: 'DELETE',
      headers: { Authorization: this.authHeader },
    });
    if (res.status === 404) {
      return;
    }
    if (!res.ok) {
      throw new Error(`WebDAV 删除失败 (${res.status}): ${relPath}`);
    }
  }
}
