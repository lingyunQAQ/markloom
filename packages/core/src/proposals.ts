import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { computeLineDiff, patchSection, type LineDiffSummary } from './markdown-utils.js';
import { resolveSafePath, Vault } from './vault.js';

export type ProposalStatus = 'pending' | 'approved' | 'rejected';
export type ProposalOperation = 'create' | 'update' | 'patch_section';

export interface ChangeProposal {
  id: string;
  status: ProposalStatus;
  targetPath: string;
  operation: ProposalOperation;
  sectionHeading?: string;
  author: string;
  authorType?: 'human' | 'agent';
  reason: string;
  baseHash: string | null;
  originalContent: string;
  proposedContent: string;
  diff: LineDiffSummary;
  createdAt: string;
  resolvedAt?: string;
  reviewedBy?: string;
  commitId?: string;
  resolutionNote?: string;
}

export interface CreateProposalInput {
  targetPath: string;
  operation: ProposalOperation;
  content: string;
  sectionHeading?: string;
  appendIfMissing?: boolean;
  author?: string;
  authorType?: 'human' | 'agent';
  reason: string;
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
}

export class ProposalStore {
  private readonly vault: Vault;
  private readonly proposalsDir: string;

  constructor(vault: Vault) {
    this.vault = vault;
    this.proposalsDir = path.join(vault.rootDir, '.markloom', 'proposals');
  }

  private proposalFilePath(id: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new Error(`非法的提案 ID: ${id}`);
    }
    return path.join(this.proposalsDir, `${id}.json`);
  }

  async createProposal(input: CreateProposalInput): Promise<ChangeProposal> {
    const { relPosix } = resolveSafePath(this.vault.rootDir, input.targetPath);
    if (!relPosix.toLowerCase().endsWith('.md')) {
      throw new Error('提案目标必须是 .md 文件');
    }

    const existing = await this.vault.readRaw(relPosix);

    if (input.operation === 'create' && existing !== null) {
      throw new Error(`目标文件已存在，无法执行 create 操作: ${relPosix}`);
    }
    if ((input.operation === 'update' || input.operation === 'patch_section') && existing === null) {
      throw new Error(`目标文件不存在，无法执行 ${input.operation} 操作: ${relPosix}`);
    }

    const originalContent = existing ?? '';
    let proposedContent: string;

    if (input.operation === 'patch_section') {
      if (!input.sectionHeading?.trim()) {
        throw new Error('patch_section 操作必须提供 sectionHeading');
      }
      proposedContent = patchSection(originalContent, input.sectionHeading, input.content, {
        appendIfMissing: input.appendIfMissing ?? true,
      });
    } else {
      proposedContent = input.content;
    }

    const id = `prop_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const proposal: ChangeProposal = {
      id,
      status: 'pending',
      targetPath: relPosix,
      operation: input.operation,
      sectionHeading: input.sectionHeading,
      author: input.author?.trim() || 'agent',
      authorType: input.authorType ?? 'agent',
      reason: input.reason.trim() || '未填写修改说明',
      baseHash: existing !== null ? sha256(existing) : null,
      originalContent,
      proposedContent,
      diff: computeLineDiff(originalContent, proposedContent),
      createdAt: new Date().toISOString(),
    };

    await fs.mkdir(this.proposalsDir, { recursive: true });
    await fs.writeFile(this.proposalFilePath(id), JSON.stringify(proposal, null, 2), 'utf-8');
    return proposal;
  }

  async listProposals(status?: ProposalStatus): Promise<ChangeProposal[]> {
    let files: string[];
    try {
      files = await fs.readdir(this.proposalsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    const proposals: ChangeProposal[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const raw = await fs.readFile(path.join(this.proposalsDir, file), 'utf-8');
      const parsed = JSON.parse(raw) as ChangeProposal;
      if (!status || parsed.status === status) {
        proposals.push(parsed);
      }
    }

    proposals.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return proposals;
  }

  async getProposal(id: string): Promise<ChangeProposal | null> {
    try {
      const raw = await fs.readFile(this.proposalFilePath(id), 'utf-8');
      return JSON.parse(raw) as ChangeProposal;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async approveProposal(
    id: string,
    options: { force?: boolean; reviewedBy?: string; commitId?: string } = {}
  ): Promise<ChangeProposal> {
    const proposal = await this.getProposal(id);
    if (!proposal) {
      throw new Error(`未找到提案: ${id}`);
    }
    if (proposal.status !== 'pending') {
      throw new Error(`提案 ${id} 当前状态为 ${proposal.status}，无法重复审批`);
    }

    const currentRaw = await this.vault.readRaw(proposal.targetPath);
    const currentHash = currentRaw !== null ? sha256(currentRaw) : null;
    if (!options.force && currentHash !== proposal.baseHash) {
      throw new Error(
        `目标文件 ${proposal.targetPath} 在提案创建后已被外部修改，请先核对内容或使用 force 确认覆盖`
      );
    }

    await this.vault.writeNote(proposal.targetPath, proposal.proposedContent);

    proposal.status = 'approved';
    proposal.resolvedAt = new Date().toISOString();
    if (options.reviewedBy?.trim()) {
      proposal.reviewedBy = options.reviewedBy.trim();
    }
    if (options.commitId?.trim()) {
      proposal.commitId = options.commitId.trim();
    }
    await fs.writeFile(this.proposalFilePath(id), JSON.stringify(proposal, null, 2), 'utf-8');
    return proposal;
  }

  async attachCommitId(id: string, commitId: string): Promise<ChangeProposal | null> {
    const proposal = await this.getProposal(id);
    if (!proposal) return null;
    proposal.commitId = commitId;
    await fs.writeFile(this.proposalFilePath(id), JSON.stringify(proposal, null, 2), 'utf-8');
    return proposal;
  }

  async rejectProposal(id: string, note?: string): Promise<ChangeProposal> {
    const proposal = await this.getProposal(id);
    if (!proposal) {
      throw new Error(`未找到提案: ${id}`);
    }
    if (proposal.status !== 'pending') {
      throw new Error(`提案 ${id} 当前状态为 ${proposal.status}，无法拒绝`);
    }

    proposal.status = 'rejected';
    proposal.resolvedAt = new Date().toISOString();
    if (note?.trim()) {
      proposal.resolutionNote = note.trim();
    }

    await fs.writeFile(this.proposalFilePath(id), JSON.stringify(proposal, null, 2), 'utf-8');
    return proposal;
  }
}
