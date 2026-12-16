---
name: inbox-organizer
description: 将 MarkLoom 知识库中的 Inbox.md 碎片灵感整理归档为结构化笔记，并通过 PR 式变更提案提交给用户审阅。
---

# Inbox 灵感整理工作流

当用户要求“整理收件箱”、“归档 Inbox”或触发定时整理任务时，严格按以下步骤执行：

## 步骤

1. **读取现状**：
   - 调用 `read_note` 读取 `Inbox.md` 的全部内容。
   - 调用 `list_notes` 了解现有知识库的目录结构、命名风格与已有标签。
2. **聚类与匹配**：
   - 将 `Inbox.md` 中的未整理条目按主题合并（例如：项目想法、阅读摘录、待办事项、技术笔记）。
   - 如果主题与某篇已有笔记高度相关，优先使用 `propose_edit`（`operation: "patch_section"` 或 `"update"`）将该条目归入对应笔记，并在正文中补充 `[[相关笔记]]` 双链。
   - 如果是独立的新主题，使用 `propose_edit`（`operation: "create"`）创建结构清晰的新笔记（包含规范的 YAML Frontmatter `title` 和 `tags`）。
3. **清理收件箱（提案）**：
   - 仅当新笔记或归档提案生成完成后，再通过 `propose_edit` 提交一个针对 `Inbox.md` 的更新提案，移除已归档的条目（保留顶部说明区块与未处理条目）。
4. **安全与汇报规则**：
   - **禁止**绕过 `propose_edit` 直接覆写本地文件，所有改动必须经用户在 MarkLoom UI 中点击批准。
   - 汇报时列出生成的 Proposal ID、目标笔记路径和摘要，等待用户审阅。
