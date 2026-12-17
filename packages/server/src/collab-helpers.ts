import {
  computeContentHash,
  GlobalInboxStore,
  patchSection,
  resolveSafePath,
  type ChangeProposal,
  type CommitActor,
  type DocCommit,
  type InboxIdea,
  type ProposalOperation,
  type WorkspaceServices,
} from '@markloom/core';

export interface ClaimIdeaParams {
  ideaId: string;
  target: WorkspaceServices;
  globalInbox: GlobalInboxStore;
  actor: CommitActor;
  mode?: 'append_inbox' | 'create_note';
  notePath?: string;
}

export interface ClaimIdeaResult {
  idea: InboxIdea;
  commit: DocCommit | null;
  workspaceId: string;
  notePath: string;
}

function formatDateCompact(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export async function claimIdeaIntoWorkspace(params: ClaimIdeaParams): Promise<ClaimIdeaResult> {
  const idea = await params.globalInbox.getIdea(params.ideaId);
  if (!idea) {
    throw new Error(`未找到该条灵感记录: ${params.ideaId}`);
  }
  if (idea.status === 'claimed') {
    throw new Error('该条灵感已被认领过');
  }

  const claimMode = params.mode ?? 'append_inbox';
  let targetRelPath = 'Inbox.md';

  const commit = await params.target.history.runExclusive(async (tx) => {
    if (claimMode === 'create_note') {
      const requested = params.notePath?.trim();
      let candidate = requested || `ideas/${formatDateCompact(new Date())}-${idea.id.slice(-4)}.md`;
      if (!candidate.toLowerCase().endsWith('.md')) {
        candidate = `${candidate}.md`;
      }
      const safe = resolveSafePath(params.target.vault.rootDir, candidate);
      targetRelPath = safe.relPosix;

      const existing = await params.target.vault.readRaw(targetRelPath);
      if (existing !== null) {
        const stem = targetRelPath.replace(/\.md$/i, '');
        targetRelPath = `${stem}-${idea.id.slice(-4)}.md`;
      }

      const firstLine = idea.content.split(/\r?\n/)[0]?.trim() || '灵感记录';
      const title = firstLine.replace(/^#+\s*/, '').slice(0, 48);
      const docContent = [
        '---',
        `title: "${title.replace(/"/g, '\\"')}"`,
        'tags: [灵感立项]',
        `sourceIdeaId: ${idea.id}`,
        `ideaAuthor: ${idea.author.name}`,
        '---',
        '',
        `# ${title}`,
        '',
        idea.content,
        '',
        `> 原灵感由 **${idea.author.name}** 于 ${new Date(idea.createdAt).toLocaleString('zh-CN')} 记录，由 **${params.actor.name}** 认领立项。`,
        '',
      ].join('\n');

      await params.target.vault.writeNote(targetRelPath, docContent);
      return tx.recordFileChanges({
        changes: [{ path: targetRelPath, beforeContent: null, afterContent: docContent }],
        message: `从全局灵感池认领立项：${title}`,
        author: params.actor,
        source: 'inbox_claim',
      });
    }

    const beforeContent = await params.target.vault.readRaw('Inbox.md');
    await params.target.vault.appendInbox(idea.content, `${idea.source}/${idea.author.name}`);
    const afterContent = await params.target.vault.readRaw('Inbox.md');
    targetRelPath = 'Inbox.md';

    return tx.recordFileChanges({
      changes: [{ path: 'Inbox.md', beforeContent, afterContent }],
      message: `认领灵感至项目收件箱：${idea.content.slice(0, 36)}`,
      author: params.actor,
      source: 'inbox_claim',
    });
  });

  const updatedIdea = await params.globalInbox.markClaimed(idea.id, {
    claimedBy: params.actor.name,
    workspaceId: params.target.meta.id,
    workspaceName: params.target.meta.name,
    notePath: targetRelPath,
  });

  return {
    idea: updatedIdea,
    commit,
    workspaceId: params.target.meta.id,
    notePath: targetRelPath,
  };
}

export class WriteConflictError extends Error {
  readonly currentHash: string | null;
  readonly latestContent: string;

  constructor(message: string, currentHash: string | null, latestContent: string) {
    super(message);
    this.name = 'WriteConflictError';
    this.currentHash = currentHash;
    this.latestContent = latestContent;
  }
}

export async function applyAgentDocumentWrite(input: {
  target: WorkspaceServices;
  targetPath: string;
  operation: ProposalOperation;
  content: string;
  sectionHeading?: string;
  appendIfMissing?: boolean;
  expectedHash?: string | null;
  agentName: string;
  reason: string;
}): Promise<
  | { mode: 'auto_commit'; commit: DocCommit | null; targetPath: string; contentHash: string }
  | { mode: 'review'; proposal: ChangeProposal }
> {
  if (input.target.meta.agentPolicy === 'review') {
    const proposal = await input.target.proposals.createProposal({
      targetPath: input.targetPath,
      operation: input.operation,
      content: input.content,
      sectionHeading: input.sectionHeading,
      appendIfMissing: input.appendIfMissing,
      author: input.agentName,
      authorType: 'agent',
      reason: input.reason,
    });
    return { mode: 'review', proposal };
  }

  return input.target.history.runExclusive(async (tx) => {
    const { relPosix } = resolveSafePath(input.target.vault.rootDir, input.targetPath);
    if (!relPosix.toLowerCase().endsWith('.md')) {
      throw new Error('目标路径必须是 .md 文件');
    }

    const existing = await input.target.vault.readRaw(relPosix);
    const currentHash = existing !== null ? computeContentHash(existing) : null;

    if (input.expectedHash !== undefined && currentHash !== input.expectedHash) {
      throw new WriteConflictError(
        `写入冲突：${relPosix} 已被其他用户或 Agent 更新，请先重新 read_note 读取最新 contentHash 再写入`,
        currentHash,
        existing ?? ''
      );
    }

    if (input.operation === 'create' && existing !== null) {
      throw new Error(`目标文件已存在，无法执行 create 操作: ${relPosix}`);
    }
    if ((input.operation === 'update' || input.operation === 'patch_section') && existing === null) {
      throw new Error(`目标文件不存在，无法执行 ${input.operation} 操作: ${relPosix}`);
    }

    let nextContent: string;
    if (input.operation === 'patch_section') {
      if (!input.sectionHeading?.trim()) {
        throw new Error('patch_section 操作必须提供 sectionHeading');
      }
      nextContent = patchSection(existing ?? '', input.sectionHeading, input.content, {
        appendIfMissing: input.appendIfMissing ?? true,
      });
    } else {
      nextContent = input.content;
    }

    const meta = await input.target.vault.writeNote(relPosix, nextContent);
    const commit = await tx.recordFileChanges({
      changes: [{ path: relPosix, beforeContent: existing, afterContent: nextContent }],
      message: input.reason.trim() || `${input.operation} ${relPosix}`,
      author: {
        id: input.agentName,
        name: input.agentName,
        type: 'agent',
      },
      source: 'mcp',
    });

    return {
      mode: 'auto_commit',
      commit,
      targetPath: relPosix,
      contentHash: meta.contentHash,
    };
  });
}
