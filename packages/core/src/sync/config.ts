import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { MaskedSyncConfig, SyncConfig } from './types.js';

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  provider: 'none',
  autoSyncOnSave: true,
  autoSyncIntervalSec: 60,
  jianguoyun: {
    endpoint: 'https://dav.jianguoyun.com/dav/',
    username: '',
    password: '',
    remoteDir: 'MarkLoom',
  },
  webdav: {
    endpoint: '',
    username: '',
    password: '',
    remoteDir: 'MarkLoom',
  },
  aliyunpan: {
    oauthProxyUrl: '',
    clientId: '',
    clientSecret: '',
    accessToken: '',
    refreshToken: '',
    expiresAt: '',
    driveId: '',
    remoteDir: 'MarkLoom',
  },
};

export function getSyncConfigPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.markloom', 'sync-config.local.json');
}

export async function loadSyncConfig(vaultRoot: string): Promise<SyncConfig> {
  const filePath = getSyncConfigPath(vaultRoot);
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<SyncConfig>;
    return {
      provider: parsed.provider ?? 'none',
      autoSyncOnSave:
        typeof parsed.autoSyncOnSave === 'boolean'
          ? parsed.autoSyncOnSave
          : DEFAULT_SYNC_CONFIG.autoSyncOnSave,
      autoSyncIntervalSec:
        typeof parsed.autoSyncIntervalSec === 'number' && parsed.autoSyncIntervalSec >= 0
          ? Math.floor(parsed.autoSyncIntervalSec)
          : DEFAULT_SYNC_CONFIG.autoSyncIntervalSec,
      jianguoyun: { ...DEFAULT_SYNC_CONFIG.jianguoyun, ...parsed.jianguoyun },
      webdav: { ...DEFAULT_SYNC_CONFIG.webdav, ...parsed.webdav },
      aliyunpan: { ...DEFAULT_SYNC_CONFIG.aliyunpan, ...parsed.aliyunpan },
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return structuredClone(DEFAULT_SYNC_CONFIG);
    }
    throw err;
  }
}

export async function saveSyncConfig(
  vaultRoot: string,
  patch: Partial<SyncConfig>
): Promise<SyncConfig> {
  const current = await loadSyncConfig(vaultRoot);

  const next: SyncConfig = {
    provider: patch.provider ?? current.provider,
    autoSyncOnSave:
      typeof patch.autoSyncOnSave === 'boolean'
        ? patch.autoSyncOnSave
        : current.autoSyncOnSave,
    autoSyncIntervalSec:
      typeof patch.autoSyncIntervalSec === 'number' && patch.autoSyncIntervalSec >= 0
        ? Math.floor(patch.autoSyncIntervalSec)
        : current.autoSyncIntervalSec,
    jianguoyun: {
      endpoint: patch.jianguoyun?.endpoint ?? current.jianguoyun.endpoint,
      username: patch.jianguoyun?.username ?? current.jianguoyun.username,
      password:
        patch.jianguoyun?.password && patch.jianguoyun.password.length > 0
          ? patch.jianguoyun.password
          : current.jianguoyun.password,
      remoteDir: patch.jianguoyun?.remoteDir ?? current.jianguoyun.remoteDir,
    },
    webdav: {
      endpoint: patch.webdav?.endpoint ?? current.webdav.endpoint,
      username: patch.webdav?.username ?? current.webdav.username,
      password:
        patch.webdav?.password && patch.webdav.password.length > 0
          ? patch.webdav.password
          : current.webdav.password,
      remoteDir: patch.webdav?.remoteDir ?? current.webdav.remoteDir,
    },
    aliyunpan: {
      oauthProxyUrl: patch.aliyunpan?.oauthProxyUrl ?? current.aliyunpan.oauthProxyUrl,
      clientId: patch.aliyunpan?.clientId ?? current.aliyunpan.clientId,
      clientSecret:
        patch.aliyunpan?.clientSecret && patch.aliyunpan.clientSecret.length > 0
          ? patch.aliyunpan.clientSecret
          : current.aliyunpan.clientSecret,
      accessToken:
        patch.aliyunpan?.accessToken && patch.aliyunpan.accessToken.length > 0
          ? patch.aliyunpan.accessToken
          : current.aliyunpan.accessToken,
      refreshToken:
        patch.aliyunpan?.refreshToken && patch.aliyunpan.refreshToken.length > 0
          ? patch.aliyunpan.refreshToken
          : current.aliyunpan.refreshToken,
      expiresAt: patch.aliyunpan?.expiresAt ?? current.aliyunpan.expiresAt,
      driveId: patch.aliyunpan?.driveId ?? current.aliyunpan.driveId,
      remoteDir: patch.aliyunpan?.remoteDir ?? current.aliyunpan.remoteDir,
    },
  };

  const filePath = getSyncConfigPath(vaultRoot);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

/**
 * 脱敏输出：绝不向前端或日志返回明文密码、Token 或 ClientSecret。
 */
export function maskSyncConfig(config: SyncConfig): MaskedSyncConfig {
  return {
    provider: config.provider,
    autoSyncOnSave: config.autoSyncOnSave,
    autoSyncIntervalSec: config.autoSyncIntervalSec,
    jianguoyun: {
      endpoint: config.jianguoyun.endpoint,
      username: config.jianguoyun.username,
      hasPassword: Boolean(config.jianguoyun.password),
      remoteDir: config.jianguoyun.remoteDir,
    },
    webdav: {
      endpoint: config.webdav.endpoint,
      username: config.webdav.username,
      hasPassword: Boolean(config.webdav.password),
      remoteDir: config.webdav.remoteDir,
    },
    aliyunpan: {
      oauthProxyUrl: config.aliyunpan.oauthProxyUrl,
      clientId: config.aliyunpan.clientId,
      hasClientSecret: Boolean(config.aliyunpan.clientSecret),
      hasAccessToken: Boolean(config.aliyunpan.accessToken),
      hasRefreshToken: Boolean(config.aliyunpan.refreshToken),
      expiresAt: config.aliyunpan.expiresAt,
      driveId: config.aliyunpan.driveId,
      remoteDir: config.aliyunpan.remoteDir,
    },
  };
}
