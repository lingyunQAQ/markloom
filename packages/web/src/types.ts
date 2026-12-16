export interface NoteMeta {
  path: string;
  title: string;
  tags: string[];
  size: number;
  updatedAt: string;
  wordCount: number;
}

export interface HeadingItem {
  level: number;
  text: string;
  line: number;
}

export interface NoteDetail extends NoteMeta {
  content: string;
  frontmatter: Record<string, string | string[]>;
  headings: HeadingItem[];
  links: string[];
  backlinks: string[];
}

export interface TreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  title?: string;
  children?: TreeNode[];
}

export interface SearchHit {
  path: string;
  title: string;
  tags: string[];
  matches: Array<{ line: number; text: string }>;
}

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged';
  value: string;
}

export interface ChangeProposal {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  targetPath: string;
  operation: 'create' | 'update' | 'patch_section';
  sectionHeading?: string;
  author: string;
  reason: string;
  originalContent: string;
  proposedContent: string;
  diff: {
    lines: DiffLine[];
    addedCount: number;
    removedCount: number;
  };
  createdAt: string;
  resolvedAt?: string;
  resolutionNote?: string;
}

export type SyncProviderKind = 'none' | 'jianguoyun' | 'webdav' | 'aliyunpan';

export interface MaskedSyncConfig {
  provider: SyncProviderKind;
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

export interface SyncReport {
  provider: SyncProviderKind;
  startedAt: string;
  finishedAt: string;
  uploaded: string[];
  downloaded: string[];
  deletedLocal: string[];
  deletedRemote: string[];
  conflicts: Array<{
    path: string;
    conflictCopyPath: string;
    reason: string;
  }>;
  unchangedCount: number;
  errors: string[];
}

export interface McpSnippetResponse {
  vaultDir: string;
  snippet: Record<string, unknown>;
  skills: Array<{
    name: string;
    title: string;
    description: string;
    path: string;
  }>;
}
