import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GlobalInboxStore, WorkspaceManager } from '@markloom/core';
import { z } from 'zod';
import { applyAgentDocumentWrite, claimIdeaIntoWorkspace } from './collab-helpers.js';

export interface CreateMcpServerOptions {
  vaultDir?: string;
  workspacesDir?: string;
  hubDataDir?: string;
  defaultAgentName?: string;
  workspaceManager?: WorkspaceManager;
}

/**
 * 创建 MarkLoom MCP Server 实例（支持多项目工作区、多 Agent 协同、提交历史与全局灵感池）。
 * 注意：运行在 stdio 模式时绝不能向 stdout 打印任何非 JSON-RPC 内容。
 */
export function createMarkLoomMcpServer(
  input: string | CreateMcpServerOptions
): McpServer {
  const opts: CreateMcpServerOptions =
    typeof input === 'string' ? { vaultDir: input } : input;

  const manager =
    opts.workspaceManager ??
    (opts.workspacesDir
      ? new WorkspaceManager({
          workspacesRoot: opts.workspacesDir,
          hubDataDir: opts.hubDataDir,
          allowExternalPaths: true,
        })
      : new WorkspaceManager({
          singleVaultDir: opts.vaultDir ?? './demo-vault',
          hubDataDir: opts.hubDataDir,
        }));

  const globalInbox = new GlobalInboxStore(manager.hubDataDir);
  const defaultAgent = opts.defaultAgentName?.trim() || 'mcp-agent';

  let initPromise: Promise<void> | null = null;
  const ensureReady = async () => {
    if (!initPromise) {
      initPromise = manager.init();
    }
    await initPromise;
  };

  const jsonResult = (payload: unknown) => ({
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  });

  const server = new McpServer({
    name: 'markloom',
    version: '0.2.0',
  });

  server.tool(
    'list_workspaces',
    '列出所有可用项目工作区（含工作区 ID、名称、路径、Agent 写入策略与笔记数）',
    {},
    async () => {
      await ensureReady();
      const metas = manager.listWorkspaces();
      const list = await Promise.all(
        metas.map(async (m) => {
          const svc = manager.getWorkspaceServices(m.id);
          const notes = await svc.vault.listNotes();
          return {
            id: m.id,
            name: m.name,
            description: m.description,
            agentPolicy: m.agentPolicy,
            noteCount: notes.length,
            isDefault: m.id === manager.getDefaultWorkspaceId(),
          };
        })
      );
      return jsonResult({ count: list.length, workspaces: list });
    }
  );

  server.tool(
    'list_notes',
    '列出指定项目工作区中的所有 Markdown 笔记元数据',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
    },
    async ({ workspace }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const notes = await svc.vault.listNotes();
      return jsonResult({
        workspaceId: svc.meta.id,
        workspaceName: svc.meta.name,
        vaultDir: svc.vault.rootDir,
        count: notes.length,
        notes,
      });
    }
  );

  server.tool(
    'search_notes',
    '按关键词或标签搜索指定项目工作区中的笔记',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
      query: z.string().optional().describe('全文检索关键词'),
      tag: z.string().optional().describe('按标签过滤'),
    },
    async ({ workspace, query, tag }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const hits = await svc.vault.searchNotes({ query, tag });
      return jsonResult({ workspaceId: svc.meta.id, count: hits.length, hits });
    }
  );

  server.tool(
    'read_note',
    '读取单篇笔记正文、contentHash（用于并发写入防冲突）、Frontmatter、TOC 与双链',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
      path: z.string().describe('笔记相对于项目根目录的路径，例如 Inbox.md'),
    },
    async ({ workspace, path: notePath }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const note = await svc.vault.readNote(notePath);
      return jsonResult({ workspaceId: svc.meta.id, ...note });
    }
  );

  server.tool(
    'write_note',
    '协同写入文档：自动遵循目标项目策略（auto_commit 放手直写并记入线性提交图；review 则自动转成待审 Diff 提案）。支持 expectedHash 乐观锁防多 Agent 并发踩踏。',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
      targetPath: z.string().describe('目标笔记相对路径，如 docs/架构设计.md'),
      operation: z.enum(['create', 'update', 'patch_section']).describe('操作类型'),
      content: z.string().describe('新正文内容（patch_section 时只填章节正文）'),
      sectionHeading: z.string().optional().describe('operation 为 patch_section 时必填目标章节标题'),
      appendIfMissing: z.boolean().optional().describe('patch_section 未找到章节时是否文末追加'),
      expectedHash: z.string().nullable().optional().describe('写入前读取到的 contentHash（新建传 null）用于冲突校验'),
      agentName: z.string().optional().describe('当前 Agent 名称标识，用于提交图记录'),
      reason: z.string().describe('本次修改说明（将显示在线性提交图或提案列表）'),
    },
    async (args) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(args.workspace);
      const res = await applyAgentDocumentWrite({
        target: svc,
        targetPath: args.targetPath,
        operation: args.operation,
        content: args.content,
        sectionHeading: args.sectionHeading,
        appendIfMissing: args.appendIfMissing,
        expectedHash: args.expectedHash,
        agentName: args.agentName?.trim() || defaultAgent,
        reason: args.reason,
      });

      if (res.mode === 'review') {
        return jsonResult({
          workspaceId: svc.meta.id,
          mode: 'review',
          message: '目标项目当前处于「提案审阅」策略，已生成待审提案等待人类确认',
          proposalId: res.proposal.id,
          targetPath: res.proposal.targetPath,
          addedLines: res.proposal.diff.addedCount,
          removedLines: res.proposal.diff.removedCount,
        });
      }

      return jsonResult({
        workspaceId: svc.meta.id,
        mode: 'auto_commit',
        message: '已直写磁盘并记录到工作区线性提交历史',
        targetPath: res.targetPath,
        contentHash: res.contentHash,
        commitId: res.commit?.id ?? null,
        shortId: res.commit?.shortId ?? null,
      });
    }
  );

  server.tool(
    'propose_edit',
    '显式提交 PR 审阅模式变更提案（无论工作区是否为直写模式，都先进入审阅台等待人工确认）',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
      targetPath: z.string().describe('目标笔记路径，如 笔记/总结.md'),
      operation: z.enum(['create', 'update', 'patch_section']).describe('操作类型'),
      content: z.string().describe('新的 Markdown 正文（patch_section 时仅填章节内部正文）'),
      sectionHeading: z.string().optional().describe('operation 为 patch_section 时必填目标章节标题'),
      appendIfMissing: z.boolean().optional().describe('patch_section 未找到标题时是否在文末追加（默认 true）'),
      author: z.string().optional().describe('提交提案的 Agent 或 Skill 名称'),
      reason: z.string().describe('本次修改的目的说明，方便用户快速审阅'),
    },
    async (args) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(args.workspace);
      const proposal = await svc.proposals.createProposal({
        targetPath: args.targetPath,
        operation: args.operation,
        content: args.content,
        sectionHeading: args.sectionHeading,
        appendIfMissing: args.appendIfMissing,
        author: args.author?.trim() || defaultAgent,
        authorType: 'agent',
        reason: args.reason,
      });
      return jsonResult({
        workspaceId: svc.meta.id,
        message: '已生成待审阅变更提案，请提示用户在 MarkLoom 审阅台确认合并',
        id: proposal.id,
        status: proposal.status,
        targetPath: proposal.targetPath,
        operation: proposal.operation,
        addedLines: proposal.diff.addedCount,
        removedLines: proposal.diff.removedCount,
      });
    }
  );

  server.tool(
    'list_history',
    '查看项目线性提交历史（区分人类/各 Agent 提交，支持游标翻页）',
    {
      workspace: z.string().optional().describe('项目工作区 ID'),
      limit: z.number().int().min(1).max(100).optional().describe('返回条数，默认 20'),
      cursor: z.string().optional().describe('分页游标（上一次返回的 nextCursor）'),
      author: z.string().optional().describe('按作者或 Agent 名称过滤'),
    },
    async ({ workspace, limit, cursor, author }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const page = await svc.history.listCommitsPage({
        limit: limit ?? 20,
        cursor,
        authorName: author,
      });
      return jsonResult({
        workspaceId: svc.meta.id,
        count: page.commits.length,
        totalCount: page.totalCount,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        commits: page.commits,
      });
    }
  );

  server.tool(
    'read_commit',
    '读取单条提交记录的完整多文件行级 Diff',
    {
      workspace: z.string().optional().describe('项目工作区 ID'),
      commitId: z.string().describe('提交 ID（cmt_...）'),
    },
    async ({ workspace, commitId }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const detail = await svc.history.getCommitDetail(commitId);
      if (!detail) {
        throw new Error(`未找到提交记录: ${commitId}`);
      }
      return jsonResult({ workspaceId: svc.meta.id, commit: detail });
    }
  );

  server.tool(
    'list_global_inbox',
    '查看跨项目全局「随手一记」灵感池中的灵感条目（先丢后认领，支持游标分页）',
    {
      status: z.enum(['open', 'claimed', 'all']).optional().describe('按认领状态过滤，默认 open'),
      limit: z.number().int().min(1).max(100).optional().describe('返回条数，默认 30'),
      cursor: z.string().optional().describe('分页游标（上一次返回的 nextCursor）'),
    },
    async ({ status, limit, cursor }) => {
      await ensureReady();
      const page = await globalInbox.listIdeasPage({
        status: status ?? 'open',
        limit: limit ?? 30,
        cursor,
      });
      return jsonResult({
        count: page.items.length,
        totalOpen: page.totalOpen,
        totalClaimed: page.totalClaimed,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        ideas: page.items,
      });
    }
  );

  server.tool(
    'capture_idea',
    '不选项目文件夹，直接丢一条灵感记录到全局「随手一记」灵感池',
    {
      content: z.string().describe('灵感文本内容'),
      agentName: z.string().optional().describe('记录者标识'),
    },
    async ({ content, agentName }) => {
      await ensureReady();
      const name = agentName?.trim() || defaultAgent;
      const idea = await globalInbox.addIdea({
        content,
        author: { id: name, name, type: 'agent' },
        source: 'mcp',
      });
      return jsonResult({ ok: true, idea });
    }
  );

  server.tool(
    'claim_idea',
    '将全局灵感池中的某条灵感认领到指定项目（追加到该项目 Inbox.md 或立项新建文档）并记入提交图',
    {
      ideaId: z.string().describe('灵感 ID（idea_...）'),
      workspace: z.string().describe('目标项目工作区 ID'),
      mode: z.enum(['append_inbox', 'create_note']).optional().describe('认领方式：追加到项目 Inbox 或立项新建笔记'),
      notePath: z.string().optional().describe('立项新建时的自定义相对路径（可选）'),
      agentName: z.string().optional().describe('执行认领的 Agent 名称'),
    },
    async ({ ideaId, workspace, mode, notePath, agentName }) => {
      await ensureReady();
      const target = manager.getWorkspaceServices(workspace);
      const name = agentName?.trim() || defaultAgent;
      const res = await claimIdeaIntoWorkspace({
        ideaId,
        target,
        globalInbox,
        actor: { id: name, name, type: 'agent' },
        mode,
        notePath,
      });
      return jsonResult(res);
    }
  );

  server.tool(
    'append_inbox',
    '向指定项目工作区内的 Inbox.md 快速追加一条记录并记入线性提交图',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
      entry: z.string().describe('记录内容'),
      source: z.string().optional().describe('来源标识，如 agent / mobile'),
    },
    async ({ workspace, entry, source }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const actorName = source?.trim() || defaultAgent;
      const res = await svc.history.runExclusive(async (tx) => {
        const beforeContent = await svc.vault.readRaw('Inbox.md');
        const meta = await svc.vault.appendInbox(entry, actorName);
        const afterContent = await svc.vault.readRaw('Inbox.md');
        const commit = await tx.recordFileChanges({
          changes: [{ path: 'Inbox.md', beforeContent, afterContent }],
          message: `记录至项目 Inbox：${entry.trim().slice(0, 36)}`,
          author: { id: actorName, name: actorName, type: 'agent' },
          source: 'inbox',
        });
        return { ok: true, workspaceId: svc.meta.id, path: meta.path, updatedAt: meta.updatedAt, commitId: commit?.id ?? null };
      });
      return jsonResult(res);
    }
  );

  server.tool(
    'list_proposals',
    '查看指定项目工作区中的 Agent 变更提案列表',
    {
      workspace: z.string().optional().describe('项目工作区 ID（省略则使用默认项目）'),
      status: z.enum(['pending', 'approved', 'rejected']).optional().describe('按状态过滤'),
    },
    async ({ workspace, status }) => {
      await ensureReady();
      const svc = manager.getWorkspaceServices(workspace);
      const list = await svc.proposals.listProposals(status);
      return jsonResult({
        workspaceId: svc.meta.id,
        count: list.length,
        proposals: list.map((p) => ({
          id: p.id,
          status: p.status,
          targetPath: p.targetPath,
          operation: p.operation,
          author: p.author,
          reason: p.reason,
          addedLines: p.diff.addedCount,
          removedLines: p.diff.removedCount,
          createdAt: p.createdAt,
        })),
      });
    }
  );

  return server;
}

export async function startMcpStdioServer(
  input: string | CreateMcpServerOptions
): Promise<void> {
  const server = createMarkLoomMcpServer(input);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[MarkLoom MCP] stdio server ready');
}
