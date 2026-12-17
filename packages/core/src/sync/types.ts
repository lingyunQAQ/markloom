export type SyncProviderKind = 'none' | 'jianguoyun' | 'webdav' | 'aliyunpan';

export interface WebDavSyncConfig {
  endpoint: string;
  username: string;
  password: string;
  remoteDir: string;
}

export interface AliyunPanSyncConfig {
  oauthProxyUrl: string;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  driveId: string;
  remoteDir: string;
}

export interface SyncConfig {
  provider: SyncProviderKind;
  autoSyncOnSave: boolean;
  autoSyncIntervalSec: number;
  jianguoyun: WebDavSyncConfig;
  webdav: WebDavSyncConfig;
  aliyunpan: AliyunPanSyncConfig;
}

export interface MaskedSyncConfig {
  provider: SyncProviderKind;
  autoSyncOnSave: boolean;
  autoSyncIntervalSec: number;
  jianguoyun: {
    endpoint: string;
    username: string;
    hasPassword: boolean;
    remoteDir: string;
  };
  webdav: {
    endpoint: string;
    username: string;
    hasPassword: boolean;
    remoteDir: string;
  };
  aliyunpan: {
    oauthProxyUrl: string;
    clientId: string;
    hasClientSecret: boolean;
    hasAccessToken: boolean;
    hasRefreshToken: boolean;
    expiresAt: string;
    driveId: string;
    remoteDir: string;
  };
}

export interface SyncAdapter {
  readonly kind: SyncProviderKind;
  readonly name: string;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  readFile(relPath: string): Promise<string | null>;
  writeFile(relPath: string, content: string): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
}

export interface ManifestEntry {
  hash: string;
  size: number;
  updatedAt: string;
}

export interface SyncManifest {
  version: 1;
  updatedAt: string;
  files: Record<string, ManifestEntry>;
}

export interface SyncState {
  version: 1;
  lastSyncAt: string;
  files: Record<string, ManifestEntry>;
}

export interface SyncConflict {
  path: string;
  conflictCopyPath: string;
  reason: string;
}

export interface SyncReport {
  provider: SyncProviderKind;
  startedAt: string;
  finishedAt: string;
  uploaded: string[];
  downloaded: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  conflicts: SyncConflict[];
  unchangedCount: number;
  errors: string[];
}
