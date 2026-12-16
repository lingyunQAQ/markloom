import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ProposalStore, Vault } from '@markloom/core';
import { z } from 'zod';

/**
 * 创建 MarkLoom MCP Server 实例。
 * 注意：运行在 stdio 模式时绝不能向 stdout 打印任何非 JSON-RPC 内容。
 */
export function createMarkLoomMcpServer(vaultDir: string): McpServer {
  const vault = new Vault(vaultDir);
  const proposals = new ProposalStore(vault);

  const server = new McpServer({
    name: 'markloom',
    version: '0.1.0',
  });

  server.tool(
    'list_notes',
    '列出知识库中的所有 Markdown 笔记元数据（路径、标题、标签、字数、更新时间）',
    {},
    async () => {
      const notes = await vault.listNotes();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ vaultDir: vault.rootDir, count: notes.length, notes }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'search_notes',
    '按关键词或标签搜索知识库中的笔记',
    {
      query: z.string().optional().describe('全文检索关键词'),
      tag: z.string().optional().describe('按标签过滤'),
    },
    async ({ query, tag }) => {
      const hits = await vault.searchNotes({ query, tag });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: hits.length, hits }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'read_note',
    '读取单篇笔记正文、Frontmatter、标题大纲（TOC）以及双向链接',
    {
      path: z.string().describe('笔记相对于知识库根目录的路径，例如 Inbox.md'),
    },
    async ({ path: notePath }) => {
      const note = await vault.readNote(notePath);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(note, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'propose_edit',
    '以 PR 审阅模式提交笔记修改提案（不直接覆写原文件，需用户在 MarkLoom UI 确认合并）',
    {
      targetPath: z.string().describe('目标笔记路径，如 笔记/总结.md'),
      operation: z.enum(['create', 'update', 'patch_section']).describe('操作类型：新建、全量更新或按章节标题局部替换'),
      content: z.string().describe('新的 Markdown 正文（若为 patch_section 则仅填该章节内部正文）'),
      sectionHeading: z.string().optional().describe('当 operation 为 patch_section 时必填，目标章节标题文本'),
      appendIfMissing: z.boolean().optional().describe('patch_section 未找到标题时是否在文末追加（默认 true）'),
      author: z.string().optional().describe('提交提案的 Agent 或 Skill 名称'),
      reason: z.string().describe('本次修改的目的说明，方便用户快速审阅'),
    },
    async (args) => {
      const proposal = await proposals.createProposal({
        targetPath: args.targetPath,
        operation: args.operation,
        content: args.content,
        sectionHeading: args.sectionHeading,
        appendIfMissing: args.appendIfMissing,
        author: args.author ?? 'mcp-agent',
        reason: args.reason,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                message: '已生成待审阅变更提案，请提示用户在 MarkLoom 审阅台确认合并',
                id: proposal.id,
                status: proposal.status,
                targetPath: proposal.targetPath,
                operation: proposal.operation,
                addedLines: proposal.diff.addedCount,
                removedLines: proposal.diff.removedCount,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.tool(
    'append_inbox',
    '向知识库 Inbox.md 快速追加一条带时间戳的灵感记录',
    {
      entry: z.string().describe('记录内容'),
      source: z.string().optional().describe('来源标识，如 agent / mobile'),
    },
    async ({ entry, source }) => {
      const meta = await vault.appendInbox(entry, source ?? 'agent');
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ok: true, path: meta.path, updatedAt: meta.updatedAt }, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'list_proposals',
    '查看当前知识库中的 Agent 变更提案列表',
    {
      status: z.enum(['pending', 'approved', 'rejected']).optional().describe('按状态过滤'),
    },
    async ({ status }) => {
      const list = await proposals.listProposals(status);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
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
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  return server;
}

export async function startMcpStdioServer(vaultDir: string): Promise<void> {
  const server = createMarkLoomMcpServer(vaultDir);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[MarkLoom MCP] stdio server ready (vault: ${vaultDir})`);
}
