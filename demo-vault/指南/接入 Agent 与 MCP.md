---
title: 接入 Agent 与 MCP
tags: [MCP, Agent, Skills]
---

# 接入 Agent 与 MCP

MarkLoom 内置标准 **MCP（Model Context Protocol）Server**，通过 stdio 协议与 Claude Code、Cursor、Antigravity 等支持 MCP 的客户端无缝连接。

## 暴露的 MCP 工具

1. `list_notes`：列出知识库目录结构与标签统计。
2. `search_notes`：按关键词或标签检索笔记及命中行号。
3. `read_note`：读取单篇全文、Frontmatter、大纲 TOC 与反向链接。
4. `propose_edit`：**核心安全工具** — 支持整篇新建/更新或按标题章节局部 Patch，只生成待审阅的变更提案（Change Proposal），不直接覆盖用户磁盘文件。
5. `append_inbox`：向 `Inbox.md` 快速追加灵感条目。
6. `list_proposals`：查看当前待审阅及历史提案状态。

## 配套 Skills

仓库 `skills/` 目录下内置了 3 个开箱即用的 `SKILL.md`：

- `inbox-organizer`：梳理 `Inbox.md` 中的碎片记录并归档为结构化笔记提案。
- `weekly-digest`：汇总近期笔记生成周报提案。
- `note-polisher`：在不丢失原意的前提下润色排版、补充 Frontmatter 与双链。

回到 [[欢迎使用 MarkLoom]]
