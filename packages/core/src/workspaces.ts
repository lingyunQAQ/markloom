import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { PublicUser } from './auth.js';
import { HistoryStore } from './history.js';
import { ProposalStore } from './proposals.js';
import { Vault } from './vault.js';

export type AgentWritePolicy = 'auto_commit' | 'review';
export type WorkspaceRole = 'owner' | 'editor' | 'viewer';

export interface WorkspaceMember {
  userId: string;
  username: string;
  role: WorkspaceRole;
}

export interface WorkspaceMeta {
  id: string;
  name: string;
  description: string;
  rootDir: string;
  agentPolicy: AgentWritePolicy;
  members: WorkspaceMember[];
  createdAt: string;
  updatedAt: string;
}

interface WorkspaceLocalConfig {
  id?: string;
  name: string;
  description: string;
  agentPolicy: AgentWritePolicy;
  members: WorkspaceMember[];
  createdAt: string;
  updatedAt: string;
}

interface RegisteredWorkspaceEntry {
  id: string;
  rootDir: string;
}

interface WorkspaceRegistryFile {
  workspaces: RegisteredWorkspaceEntry[];
}

export interface WorkspaceServices {
  meta: WorkspaceMeta;
  vault: Vault;
  proposals: ProposalStore;
  history: HistoryStore;
}

export interface WorkspaceManagerOptions {
  singleVaultDir?: string;
  workspacesRoot?: string;
  hubDataDir?: string;
  allowExternalPaths?: boolean;
}

const ROLE_WEIGHT: Record<WorkspaceRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
};

function sanitizeSlug(input: string, fallback = 'project'): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(cleaned)) {
    return cleaned;
  }
  const hash = crypto.createHash('sha256').update(input, 'utf-8').digest('hex').slice(0, 6);
  return `${fallback}-${hash}`;
}

function isValidWorkspaceId(id: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id);
}

export class WorkspaceManager {
  readonly isSingleVaultMode: boolean;
  readonly workspacesRoot: string;
  readonly hubDataDir: string;
  readonly allowExternalPaths: boolean;
  private readonly singleVaultDir?: string;
  private readonly registryPath: string;
  private readonly cache = new Map<string, WorkspaceServices>();
  private defaultWorkspaceId = '';

  constructor(options: WorkspaceManagerOptions) {
    if (options.singleVaultDir) {
      this.isSingleVaultMode = true;
      this.singleVaultDir = path.resolve(options.singleVaultDir);
      this.workspacesRoot = path.dirname(this.singleVaultDir);
      this.hubDataDir = options.hubDataDir
        ? path.resolve(options.hubDataDir)
        : path.join(this.singleVaultDir, '.markloom');
      this.allowExternalPaths = false;
    } else if (options.workspacesRoot) {
      this.isSingleVaultMode = false;
      this.workspacesRoot = path.resolve(options.workspacesRoot);
      this.hubDataDir = options.hubDataDir
        ? path.resolve(options.hubDataDir)
        : path.join(this.workspacesRoot, '.markloom-hub');
      this.allowExternalPaths = options.allowExternalPaths ?? true;
    } else {
      throw new Error('WorkspaceManager 必须指定 singleVaultDir 或 workspacesRoot');
    }

    this.registryPath = path.join(this.hubDataDir, 'workspaces.json');
  }

  private workspaceConfigPath(rootDir: string): string {
    return path.join(rootDir, '.markloom', 'workspace.json');
  }

  private async readWorkspaceConfig(rootDir: string, fallbackId: string): Promise<WorkspaceMeta> {
    const cfgPath = this.workspaceConfigPath(rootDir);
    try {
      const raw = await fs.readFile(cfgPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceLocalConfig>;
      const now = new Date().toISOString();
      const id = parsed.id && isValidWorkspaceId(parsed.id) ? parsed.id : fallbackId;
      return {
        id,
        name: parsed.name?.trim() || path.basename(rootDir),
        description: parsed.description ?? '',
        rootDir,
        agentPolicy: parsed.agentPolicy === 'review' ? 'review' : 'auto_commit',
        members: Array.isArray(parsed.members) ? parsed.members : [],
        createdAt: parsed.createdAt ?? now,
        updatedAt: parsed.updatedAt ?? now,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
      const now = new Date().toISOString();
      const meta: WorkspaceMeta = {
        id: fallbackId,
        name: path.basename(rootDir),
        description: '',
        rootDir,
        agentPolicy: 'auto_commit',
        members: [],
        createdAt: now,
        updatedAt: now,
      };
      await this.writeWorkspaceConfig(meta);
      return meta;
    }
  }

  private async writeWorkspaceConfig(meta: WorkspaceMeta): Promise<void> {
    const cfgPath = this.workspaceConfigPath(meta.rootDir);
    await fs.mkdir(path.dirname(cfgPath), { recursive: true });
    const payload: WorkspaceLocalConfig = {
      id: meta.id,
      name: meta.name,
      description: meta.description,
      agentPolicy: meta.agentPolicy,
      members: meta.members,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
    };
    await fs.writeFile(cfgPath, JSON.stringify(payload, null, 2), 'utf-8');
  }

  private async readRegistry(): Promise<RegisteredWorkspaceEntry[]> {
    try {
      const raw = await fs.readFile(this.registryPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceRegistryFile>;
      return Array.isArray(parsed.workspaces) ? parsed.workspaces : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }

  private async writeRegistry(entries: RegisteredWorkspaceEntry[]): Promise<void> {
    await fs.mkdir(this.hubDataDir, { recursive: true });
    await fs.writeFile(this.registryPath, JSON.stringify({ workspaces: entries }, null, 2), 'utf-8');
  }

  private buildServices(meta: WorkspaceMeta): WorkspaceServices {
    const vault = new Vault(meta.rootDir);
    const proposals = new ProposalStore(vault);
    const history = new HistoryStore(meta.rootDir);
    return { meta, vault, proposals, history };
  }

  async init(): Promise<void> {
    await fs.mkdir(this.hubDataDir, { recursive: true });
    this.cache.clear();

    if (this.isSingleVaultMode && this.singleVaultDir) {
      await fs.mkdir(this.singleVaultDir, { recursive: true });
      const fallbackId = sanitizeSlug(path.basename(this.singleVaultDir), 'default');
      const meta = await this.readWorkspaceConfig(this.singleVaultDir, fallbackId);
      const services = this.buildServices(meta);
      await services.history.ensureBaseline();
      this.cache.set(meta.id, services);
      this.defaultWorkspaceId = meta.id;
      return;
    }

    await fs.mkdir(this.workspacesRoot, { recursive: true });

    const dirEntries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
    const discovered = new Map<string, string>();

    for (const entry of dirEntries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const absDir = path.join(this.workspacesRoot, entry.name);
      const slug = sanitizeSlug(entry.name, 'project');
      discovered.set(path.resolve(absDir), slug);
    }

    // 合入通过注册表挂载的外部文件夹（仅当允许外部路径时生效）
    const registryEntries = await this.readRegistry();
    for (const item of registryEntries) {
      const resolved = path.resolve(item.rootDir);
      if (!this.allowExternalPaths) {
        const insideRoot =
          resolved === this.workspacesRoot || resolved.startsWith(this.workspacesRoot + path.sep);
        if (!insideRoot) continue;
      }
      try {
        const stat = await fs.stat(resolved);
        if (stat.isDirectory()) {
          discovered.set(resolved, isValidWorkspaceId(item.id) ? item.id : sanitizeSlug(item.id));
        }
      } catch {
        // 忽略已失效目录
      }
    }

    // 若多工作区目录为空，自动创建首个示例项目
    if (discovered.size === 0) {
      const defaultDir = path.join(this.workspacesRoot, 'default-project');
      await fs.mkdir(defaultDir, { recursive: true });
      const welcomeVault = new Vault(defaultDir);
      await welcomeVault.writeNote(
        'README.md',
        `---\ntitle: 默认项目文档\ntags: [项目, 概览]\n---\n\n# 默认项目文档\n\n这是一个独立隔离的项目工作区，你可以在左上角切换或新建其他项目。\n`
      );
      discovered.set(path.resolve(defaultDir), 'default-project');
    }

    const usedIds = new Set<string>();
    const sortedDirs = Array.from(discovered.keys()).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

    for (const absDir of sortedDirs) {
      let candidateId = discovered.get(absDir) ?? sanitizeSlug(path.basename(absDir));
      const meta = await this.readWorkspaceConfig(absDir, candidateId);
      candidateId = meta.id;
      while (usedIds.has(candidateId)) {
        candidateId = `${meta.id}-${crypto.randomBytes(2).toString('hex')}`;
      }
      if (candidateId !== meta.id) {
        meta.id = candidateId;
        await this.writeWorkspaceConfig(meta);
      }
      usedIds.add(meta.id);
      const services = this.buildServices(meta);
      await services.history.ensureBaseline();
      this.cache.set(meta.id, services);
      if (!this.defaultWorkspaceId) {
        this.defaultWorkspaceId = meta.id;
      }
    }
  }

  getDefaultWorkspaceId(): string {
    return this.defaultWorkspaceId;
  }

  canAccess(meta: WorkspaceMeta, user: PublicUser | null, requiredRole: WorkspaceRole): boolean {
    if (!user) return true; // 本地免登录模式
    if (user.isAdmin) return true;
    const member = meta.members.find(
      (m) => m.userId === user.id || m.username.toLowerCase() === user.username.toLowerCase()
    );
    if (!member) return false;
    return ROLE_WEIGHT[member.role] >= ROLE_WEIGHT[requiredRole];
  }

  listWorkspaces(user: PublicUser | null = null): WorkspaceMeta[] {
    return Array.from(this.cache.values())
      .map((s) => s.meta)
      .filter((m) => this.canAccess(m, user, 'viewer'));
  }

  getWorkspaceServices(id?: string): WorkspaceServices {
    const targetId = id || this.defaultWorkspaceId;
    const hit = this.cache.get(targetId);
    if (!hit) {
      throw new Error(`未找到项目工作区: ${targetId}`);
    }
    return hit;
  }

  async createWorkspace(input: {
    id?: string;
    name: string;
    description?: string;
    externalPath?: string;
    agentPolicy?: AgentWritePolicy;
    owner?: PublicUser | null;
  }): Promise<WorkspaceMeta> {
    const name = input.name.trim();
    if (!name) {
      throw new Error('项目名称不能为空');
    }

    if (this.isSingleVaultMode) {
      throw new Error('当前为单库兼容模式（--vault），请使用 --workspaces 启动以管理多个项目工作区');
    }

    let id = input.id?.trim() ? sanitizeSlug(input.id) : sanitizeSlug(name);
    while (this.cache.has(id)) {
      id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
    }

    let rootDir: string;
    if (input.externalPath?.trim()) {
      if (!this.allowExternalPaths) {
        throw new Error('服务器模式禁止挂载工作区根目录之外的自定义磁盘路径');
      }
      rootDir = path.resolve(input.externalPath.trim());
    } else {
      rootDir = path.join(this.workspacesRoot, id);
    }

    await fs.mkdir(rootDir, { recursive: true });
    const now = new Date().toISOString();
    const members: WorkspaceMember[] = input.owner
      ? [{ userId: input.owner.id, username: input.owner.username, role: 'owner' }]
      : [];

    const meta: WorkspaceMeta = {
      id,
      name,
      description: input.description?.trim() ?? '',
      rootDir,
      agentPolicy: input.agentPolicy === 'review' ? 'review' : 'auto_commit',
      members,
      createdAt: now,
      updatedAt: now,
    };
    await this.writeWorkspaceConfig(meta);

    // 若文件夹是全新的，放置一篇起始 README 方便立即预览
    const vault = new Vault(rootDir);
    const existingNotes = await vault.listNotes();
    if (existingNotes.length === 0) {
      await vault.writeNote(
        'README.md',
        `---\ntitle: ${name}\ntags: [项目]\n---\n\n# ${name}\n\n${meta.description || '欢迎来到新项目开发文档空间。'}\n`
      );
    }

    const services = this.buildServices(meta);
    await services.history.ensureBaseline();
    this.cache.set(meta.id, services);
    if (!this.defaultWorkspaceId) {
      this.defaultWorkspaceId = meta.id;
    }

    if (input.externalPath?.trim()) {
      const reg = await this.readRegistry();
      if (!reg.some((item) => path.resolve(item.rootDir) === rootDir)) {
        reg.push({ id: meta.id, rootDir });
        await this.writeRegistry(reg);
      }
    }

    return meta;
  }

  async updateWorkspace(
    id: string,
    patch: {
      name?: string;
      description?: string;
      agentPolicy?: AgentWritePolicy;
      members?: WorkspaceMember[];
    }
  ): Promise<WorkspaceMeta> {
    const services = this.getWorkspaceServices(id);
    const next: WorkspaceMeta = {
      ...services.meta,
      name: patch.name?.trim() || services.meta.name,
      description: patch.description !== undefined ? patch.description.trim() : services.meta.description,
      agentPolicy: patch.agentPolicy ?? services.meta.agentPolicy,
      members: patch.members ?? services.meta.members,
      updatedAt: new Date().toISOString(),
    };
    await this.writeWorkspaceConfig(next);
    services.meta = next;
    return next;
  }

  /**
   * 为已有全部工作区补全首个管理员 owner 权限（首次初始化服务器账号时调用）。
   */
  async grantOwnerToAll(user: PublicUser): Promise<void> {
    for (const services of this.cache.values()) {
      const exists = services.meta.members.some((m) => m.userId === user.id);
      if (!exists) {
        services.meta.members.push({
          userId: user.id,
          username: user.username,
          role: 'owner',
        });
        services.meta.updatedAt = new Date().toISOString();
        await this.writeWorkspaceConfig(services.meta);
      }
    }
  }
}
