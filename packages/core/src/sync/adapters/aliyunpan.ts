import type { AliyunPanSyncConfig, SyncAdapter, SyncProviderKind } from '../types.js';

export interface AliyunQrCodeResult {
  sid: string;
  qrCodeUrl: string;
}

export interface AliyunQrPollResult {
  status: 'WaitLogin' | 'ScanSuccess' | 'LoginSuccess' | 'QRCodeExpired' | string;
  authCode?: string;
}

export interface AliyunTokenResult {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
}

export interface AliyunPanAdapterOptions {
  config: AliyunPanSyncConfig;
  onTokenUpdate?: (tokens: AliyunTokenResult & { driveId?: string }) => Promise<void> | void;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  apiBaseUrl?: string;
  oauthBaseUrl?: string;
}

const DEFAULT_API_BASE = 'https://openapi.alipan.com';

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AliyunPanAdapter implements SyncAdapter {
  readonly kind: SyncProviderKind = 'aliyunpan';
  readonly name = '阿里云盘 OpenAPI';

  private config: AliyunPanSyncConfig;
  private readonly onTokenUpdate?: AliyunPanAdapterOptions['onTokenUpdate'];
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly apiBase: string;
  private readonly oauthBase: string;
  private readonly folderCache = new Map<string, string>();

  constructor(options: AliyunPanAdapterOptions) {
    this.config = { ...options.config };
    this.onTokenUpdate = options.onTokenUpdate;
    this.fetchFn = options.fetchImpl ?? fetch;
    this.sleepFn = options.sleepImpl ?? defaultSleep;
    this.apiBase = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    this.oauthBase = (options.oauthBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
  }

  private get proxyUrl(): string {
    return this.config.oauthProxyUrl.trim().replace(/\/+$/, '');
  }

  /**
   * 1. 获取扫码登录二维码（支持 OAuth 中转代理或自填 ClientID/Secret）
   */
  async requestQrCode(): Promise<AliyunQrCodeResult> {
    if (this.proxyUrl) {
      const res = await this.fetchFn(`${this.proxyUrl}/qrcode`, { method: 'POST' });
      const data = (await res.json()) as { sid?: string; qrCodeUrl?: string; message?: string; error?: string };
      if (!res.ok || !data.sid || !data.qrCodeUrl) {
        throw new Error(data.error || data.message || `获取阿里云盘二维码失败 (${res.status})`);
      }
      return { sid: data.sid, qrCodeUrl: data.qrCodeUrl };
    }

    if (!this.config.clientId || !this.config.clientSecret) {
      throw new Error('请先配置 OAuth 中转地址，或填写阿里云盘开放平台 ClientID 与 ClientSecret');
    }

    const res = await this.fetchFn(`${this.oauthBase}/oauth/authorize/qrcode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        scopes: ['user:base', 'file:all:read', 'file:all:write'],
      }),
    });
    const data = (await res.json()) as { sid?: string; qrCodeUrl?: string; message?: string };
    if (!res.ok || !data.sid || !data.qrCodeUrl) {
      throw new Error(data.message || `获取阿里云盘二维码失败 (${res.status})`);
    }
    return { sid: data.sid, qrCodeUrl: data.qrCodeUrl };
  }

  /**
   * 2. 轮询扫码状态
   */
  async pollQrCodeStatus(sid: string): Promise<AliyunQrPollResult> {
    const url = this.proxyUrl
      ? `${this.proxyUrl}/qrcode/status?sid=${encodeURIComponent(sid)}`
      : `${this.oauthBase}/oauth/qrcode/${encodeURIComponent(sid)}/status`;
    const res = await this.fetchFn(url, { method: 'GET' });
    const data = (await res.json()) as AliyunQrPollResult & { message?: string; error?: string };
    if (!res.ok) {
      throw new Error(data.error || data.message || `查询扫码状态失败 (${res.status})`);
    }
    return { status: data.status, authCode: data.authCode };
  }

  /**
   * 3. 使用授权码换取 Token
   */
  async exchangeAuthCode(authCode: string): Promise<AliyunTokenResult> {
    let res: Response;
    if (this.proxyUrl) {
      res = await this.fetchFn(`${this.proxyUrl}/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: authCode }),
      });
    } else {
      res = await this.fetchFn(`${this.oauthBase}/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          grant_type: 'authorization_code',
          code: authCode,
        }),
      });
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      message?: string;
      error?: string;
    };
    if (!res.ok || !data.access_token || !data.refresh_token) {
      throw new Error(data.error || data.message || `兑换 Token 失败 (${res.status})`);
    }

    const expiresAt = new Date(Date.now() + (data.expires_in ?? 7200) * 1000).toISOString();
    const tokens: AliyunTokenResult = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt,
    };
    this.config.accessToken = tokens.accessToken;
    this.config.refreshToken = tokens.refreshToken;
    this.config.expiresAt = tokens.expiresAt;
    await this.onTokenUpdate?.(tokens);
    return tokens;
  }

  /**
   * 4. 刷新 Access Token
   */
  async refreshAccessToken(): Promise<AliyunTokenResult> {
    if (!this.config.refreshToken) {
      throw new Error('缺少 refresh_token，请重新扫码授权阿里云盘');
    }

    let res: Response;
    if (this.proxyUrl) {
      res = await this.fetchFn(`${this.proxyUrl}/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: this.config.refreshToken }),
      });
    } else {
      if (!this.config.clientId || !this.config.clientSecret) {
        throw new Error('缺少 ClientID/ClientSecret 或 OAuth 中转地址，无法刷新令牌');
      }
      res = await this.fetchFn(`${this.oauthBase}/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: this.config.refreshToken,
        }),
      });
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      message?: string;
      error?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(data.error || data.message || `刷新 Token 失败 (${res.status})`);
    }

    const tokens: AliyunTokenResult = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? this.config.refreshToken,
      expiresAt: new Date(Date.now() + (data.expires_in ?? 7200) * 1000).toISOString(),
    };
    this.config.accessToken = tokens.accessToken;
    this.config.refreshToken = tokens.refreshToken;
    this.config.expiresAt = tokens.expiresAt;
    await this.onTokenUpdate?.(tokens);
    return tokens;
  }

  /**
   * 封装带 429 频控指数退避重试与 401 自动刷新的 API 调用。
   */
  private async callApi<T>(endpoint: string, body: Record<string, unknown>, allowNotFound = false): Promise<T | null> {
    if (!this.config.accessToken) {
      throw new Error('阿里云盘尚未授权登录，请先扫码获取 Token');
    }

    let refreshed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await this.fetchFn(`${this.apiBase}${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (res.status === 401 && !refreshed && this.config.refreshToken) {
        refreshed = true;
        await this.refreshAccessToken();
        continue;
      }

      const text = await res.text();
      const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};

      if (res.status === 429 || parsed.code === 'TooManyRequests') {
        if (attempt < 3) {
          await this.sleepFn(250 * Math.pow(2, attempt));
          continue;
        }
      }

      if (
        allowNotFound &&
        (res.status === 404 || parsed.code === 'NotFound.File' || parsed.code === 'NotFound.FileId')
      ) {
        return null;
      }

      if (!res.ok) {
        const msg = String(parsed.message || parsed.code || res.statusText);
        throw new Error(`阿里云盘 API 错误 (${res.status} ${endpoint}): ${msg}`);
      }

      return parsed as T;
    }

    throw new Error(`阿里云盘 API 触发频控且重试耗尽: ${endpoint}`);
  }

  private async ensureDriveId(): Promise<string> {
    if (this.config.driveId) {
      return this.config.driveId;
    }
    const info = await this.callApi<{ default_drive_id?: string; resource_drive_id?: string }>(
      '/adrive/v1.0/user/getDriveInfo',
      {}
    );
    const driveId = info?.default_drive_id || info?.resource_drive_id;
    if (!driveId) {
      throw new Error('无法获取阿里云盘默认 drive_id');
    }
    this.config.driveId = driveId;
    await this.onTokenUpdate?.({
      accessToken: this.config.accessToken,
      refreshToken: this.config.refreshToken,
      expiresAt: this.config.expiresAt,
      driveId,
    });
    return driveId;
  }

  private normalizeRemotePath(relPath: string): string {
    const baseSegs = this.config.remoteDir
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    const fileSegs = relPath
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    return `/${[...baseSegs, ...fileSegs].join('/')}`;
  }

  private async getFileByPath(driveId: string, fullRemotePath: string): Promise<{ file_id: string; type: string } | null> {
    return this.callApi<{ file_id: string; type: string }>(
      '/adrive/v1.0/openFile/get_by_path',
      { drive_id: driveId, file_path: fullRemotePath },
      true
    );
  }

  private async ensureFolderBySegments(driveId: string, dirSegments: string[]): Promise<string> {
    if (dirSegments.length === 0) {
      return 'root';
    }

    let parentId = 'root';
    let accPath = '';

    for (const seg of dirSegments) {
      accPath = `${accPath}/${seg}`;
      const cached = this.folderCache.get(accPath);
      if (cached) {
        parentId = cached;
        continue;
      }

      const existing = await this.getFileByPath(driveId, accPath);
      if (existing) {
        this.folderCache.set(accPath, existing.file_id);
        parentId = existing.file_id;
        continue;
      }

      const created = await this.callApi<{ file_id: string }>(
        '/adrive/v1.0/openFile/create',
        {
          drive_id: driveId,
          parent_file_id: parentId,
          name: seg,
          type: 'folder',
          check_name_mode: 'refuse',
        }
      );
      if (!created?.file_id) {
        throw new Error(`创建阿里云盘目录失败: ${accPath}`);
      }
      this.folderCache.set(accPath, created.file_id);
      parentId = created.file_id;
    }

    return parentId;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    if (!this.config.accessToken) {
      return { ok: false, message: '尚未授权阿里云盘，请先完成扫码登录' };
    }
    try {
      const driveId = await this.ensureDriveId();
      const baseSegs = this.config.remoteDir
        .replace(/\\/g, '/')
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
      await this.ensureFolderBySegments(driveId, baseSegs);
      return { ok: true, message: `阿里云盘连接正常（Drive: ${driveId}）` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: msg };
    }
  }

  async readFile(relPath: string): Promise<string | null> {
    const driveId = await this.ensureDriveId();
    const fullPath = this.normalizeRemotePath(relPath);
    const meta = await this.getFileByPath(driveId, fullPath);
    if (!meta) {
      return null;
    }

    const dl = await this.callApi<{ url?: string }>('/adrive/v1.0/openFile/getDownloadUrl', {
      drive_id: driveId,
      file_id: meta.file_id,
    });
    if (!dl?.url) {
      throw new Error(`未能获取文件下载链接: ${relPath}`);
    }

    const res = await this.fetchFn(dl.url, { method: 'GET' });
    if (!res.ok) {
      throw new Error(`下载阿里云盘文件失败 (${res.status}): ${relPath}`);
    }
    return res.text();
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const driveId = await this.ensureDriveId();
    const fullPath = this.normalizeRemotePath(relPath);
    const segments = fullPath.split('/').filter(Boolean);
    const fileName = segments[segments.length - 1];
    const dirSegments = segments.slice(0, -1);

    const parentId = await this.ensureFolderBySegments(driveId, dirSegments);

    // 阿里云盘 OpenAPI create 不支持直接 overwrite，先将旧同名文件安全移入回收站
    const existing = await this.getFileByPath(driveId, fullPath);
    if (existing) {
      await this.callApi('/adrive/v1.0/openFile/recyclebin/trash', {
        drive_id: driveId,
        file_id: existing.file_id,
      });
    }

    const size = Buffer.byteLength(content, 'utf-8');
    const created = await this.callApi<{
      file_id: string;
      upload_id?: string;
      rapid_upload?: boolean;
      part_info_list?: Array<{ part_number: number; upload_url?: string }>;
    }>('/adrive/v1.0/openFile/create', {
      drive_id: driveId,
      parent_file_id: parentId,
      name: fileName,
      type: 'file',
      check_name_mode: 'refuse',
      size,
      part_info_list: [{ part_number: 1 }],
    });

    if (!created?.file_id) {
      throw new Error(`阿里云盘创建文件记录失败: ${relPath}`);
    }

    if (!created.rapid_upload) {
      const uploadUrl = created.part_info_list?.[0]?.upload_url;
      if (!uploadUrl) {
        throw new Error(`阿里云盘未返回上传地址 upload_url: ${relPath}`);
      }
      const putRes = await this.fetchFn(uploadUrl, {
        method: 'PUT',
        body: content,
      });
      if (!putRes.ok) {
        throw new Error(`阿里云盘分片上传失败 (${putRes.status}): ${relPath}`);
      }

      await this.callApi('/adrive/v1.0/openFile/complete', {
        drive_id: driveId,
        file_id: created.file_id,
        upload_id: created.upload_id,
      });
    }
  }

  async deleteFile(relPath: string): Promise<void> {
    const driveId = await this.ensureDriveId();
    const fullPath = this.normalizeRemotePath(relPath);
    const existing = await this.getFileByPath(driveId, fullPath);
    if (!existing) {
      return;
    }
    await this.callApi('/adrive/v1.0/openFile/recyclebin/trash', {
      drive_id: driveId,
      file_id: existing.file_id,
    });
  }
}
