export interface NoteMeta {
  path: string;
  title: string;
  tags: string[];
  size: number;
  updatedAt: string;
  wordCount: number;
  contentHash?: string;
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
  contentHash: string;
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

export interface LineDiffSummary {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
}

export interface ChangeProposal {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  targetPath: string;
  operation: 'create' | 'update' | 'patch_section';
  sectionHeading?: string;
  author: string;
  authorType?: 'human' | 'agent';
  reason: string;
  originalContent: string;
  proposedContent: string;
  diff: LineDiffSummary;
  createdAt: string;
  resolvedAt?: string;
  reviewedBy?: string;
  commitId?: string;
  resolutionNote?: string;
}

export type ServerDeployMode = 'local' | 'server';
export type AgentWritePolicy = 'auto_commit' | 'review';
export type WorkspaceRole = 'owner' | 'editor' | 'viewer';

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
  createdAt: string;
}

export interface WorkspaceMember {
  userId: string;
  username: string;
  role: WorkspaceRole;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  description: string;
  rootDir: string;
  agentPolicy: AgentWritePolicy;
  members: WorkspaceMember[];
  createdAt: string;
  updatedAt: string;
  stats?: {
    noteCount: number;
    pendingProposals: number;
    commitCount: number;
    externalChanges: number;
  };
}

export type CommitAuthorType = 'human' | 'agent' | 'system';

export interface CommitActor {
  id: string;
  name: string;
  type: CommitAuthorType;
}

export interface CommitFileChange {
  path: string;
  action: 'create' | 'update' | 'delete';
  beforeHash: string | null;
  afterHash: string | null;
  addedCount: number;
  removedCount: number;
}

export interface DocCommit {
  id: string;
  shortId: string;
  parentId: string | null;
  message: string;
  author: CommitActor;
  reviewedBy?: { id: string; name: string };
  source: string;
  proposalId?: string;
  createdAt: string;
  changes: CommitFileChange[];
}

export interface CommitDetail extends DocCommit {
  fileDiffs: Array<CommitFileChange & { diff: LineDiffSummary }>;
}

export interface ExternalChangeItem extends CommitFileChange {
  diff: LineDiffSummary;
}

export interface InboxIdea {
  id: string;
  content: string;
  author: { id: string; name: string; type: 'human' | 'agent' };
  source: string;
  status: 'open' | 'claimed';
  createdAt: string;
  claimedAt?: string;
  claimedBy?: string;
  claimedWorkspaceId?: string;
  claimedWorkspaceName?: string;
  claimedNotePath?: string;
}

export interface ConflictInfo {
  currentHash: string | null;
  latestContent: string;
  diff: LineDiffSummary;
}

export type RuntimeConnectionMode = 'same-origin' | 'remote-server' | 'standalone';

export interface SyncStatusInfo {
  syncing: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  lastSummary: string | null;
}

export type SyncProviderKind = 'none' | 'jianguoyun' | 'webdav' | 'aliyunpan';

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
  workspacesRoot?: string | null;
  snippet: Record<string, unknown>;
  skills: Array<{
    name: string;
    title: string;
    description: string;
    path: string;
  }>;
}
