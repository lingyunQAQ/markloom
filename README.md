# MarkLoom

**本地优先、三端互通、Agent 原生的开源 Markdown 编辑器与展示器**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-green.svg)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/MCP-Ready-purple.svg)](https://modelcontextprotocol.io/)

MarkLoom 让你的所有笔记以纯正的 `.md` 文件保留在本地硬盘，同时通过 **坚果云 WebDAV / 阿里云盘 OpenAPI（扫码登录）/ 通用 WebDAV** 实现三端互通，并提供面向 AI Agent 的 **MCP Server + Skills + PR 式 Diff 审阅工作台**。

---

## 核心差异点

1. **开源且数据完全归属自己**：零私有格式、零厂商锁定，所有笔记就是本地文件夹里的标准 `.md` 文件。
2. **多云开箱同步（不止绑定阿里云盘）**：
   - **坚果云 WebDAV**：国内最稳、无需自建服务器，填入邮箱与第三方应用密码即可三端同步。
   - **阿里云盘 OpenAPI**：支持扫码登录，采用 **Manifest 三向增量同步**，避免目录递归触发 `429` 限流。
   - **通用 WebDAV**：兼容 NAS、AList / OpenList、Nextcloud 等。
   - **并发冲突零丢数据**：两端同时编辑同一笔记时，自动保留本地版本并将远端版本另存为 `*.conflict-remote-*.md`。
3. **三端自适应 + PWA**：
   - **桌面端**：三栏工作台（目录检索、编辑/分屏/阅读展示、TOC 大纲与双向链接）。
   - **手机 / 平板端**：底部 5 栏移动导航（笔记 / 展示 / 速记 Inbox / Agent 审批 / 云同步），支持安装为 PWA 应用，局域网启动即可用手机访问。
4. **Agent 原生协作（MCP + Skills + PR 式审阅）**：
   - 内置标准 stdio MCP Server（`list_notes`、`search_notes`、`read_note`、`propose_edit`、`append_inbox`、`list_proposals`）。
   - **PR 式安全护栏**：Agent 调用 `propose_edit` 不会直接覆盖正文，而是生成带有逐行红绿 Diff 的变更提案（Change Proposal），你在电脑或手机上点击「批准合并」才正式落盘。

---

## 架构概览

```mermaid
flowchart LR
    Disk["本地 Markdown 仓库 (*.md)"] <--> Core["@markloom/core (Vault / Proposals / SyncEngine)"]
    Core <-->|Manifest 三向增量同步| Cloud["坚果云 WebDAV / 阿里云盘 / NAS"]
    Core <--> Server["@markloom/server (Hono HTTP + MCP stdio)"]
    Server <--> Web["@markloom/web (桌面/平板/手机 PWA)"]
    Server <-->|MCP + SKILL.md| Agent["Claude Code / Cursor / Antigravity"]
```

---

## 快速开始

### 1. 安装与构建

> 环境要求：Node.js >= 22、pnpm >= 9

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
pnpm install
pnpm build
```

### 2. 启动本地服务（自带演示知识库）

```bash
# 本机访问（默认加载 ./demo-vault，端口 3456）
pnpm start

# 或指定你自己的本地笔记目录 + 开启局域网手机访问 + 访问令牌保护
node packages/server/dist/cli.js serve --vault /path/to/your-notes --host 0.0.0.0 --port 3456 --token my-secret
```

启动后浏览器打开 `http://127.0.0.1:3456`（同一 Wi-Fi 下手机可直接访问终端打印的局域网 IP，并选择「添加到主屏幕」作为 PWA 使用）。

---

## 云同步配置指南

### 方式 A：坚果云 WebDAV（推荐入门）

1. 登录坚果云网页版 → 右上角「账户信息」→「安全选项」→「第三方应用管理」→ 添加应用密码。
2. 在 MarkLoom 右上角点击「云同步」→ 选择 **坚果云 WebDAV**：
   - 地址保持默认 `https://dav.jianguoyun.com/dav/`
   - 账号填写坚果云邮箱，密码填写刚才生成的**应用密码**
   - 点击「测试连接」→「立即同步」。

### 方式 B：阿里云盘 OpenAPI（扫码登录）

由于客户端开源不能硬编码 `ClientSecret`，我们提供了几十行完全开源的 Cloudflare Worker 扫码中转脚本（位于 [`workers/aliyunpan-oauth`](./workers/aliyunpan-oauth/README.md)）：

1. 在阿里云盘开放平台创建应用获取 `ClientID` 和 `ClientSecret`。
2. 按 [`workers/aliyunpan-oauth/README.md`](./workers/aliyunpan-oauth/README.md) 部署你自己的 Worker（或直接在面板自填开发者密钥）。
3. 在 MarkLoom 同步弹窗点击「获取扫码二维码」，用阿里云盘 App 扫码即可完成授权并同步。

> **隐私安全说明**：所有云盘密码、Token、ClientSecret 均保存在本地 `<vault>/.markloom/sync-config.local.json`，`SyncEngine` 与接口层均已做强制隔离与脱敏，绝不会上传云端。

---

## 接入 AI Agent（MCP + Skills）

### 1. 配置 MCP Server

在 MarkLoom 界面点击右上角「**MCP 接入**」可一键复制针对当前知识库生成的 JSON；或手动写入 Claude Code / Cursor / Antigravity 的 MCP 配置：

```json
{
  "mcpServers": {
    "markloom": {
      "command": "node",
      "args": [
        "/abs/path/to/markloom/packages/server/dist/cli.js",
        "mcp",
        "--vault",
        "/abs/path/to/your-notes"
      ]
    }
  }
}
```

### 2. 内置 Agent Skills

仓库 [`skills/`](./skills) 目录提供 3 个开箱即用的标准 `SKILL.md` 工作流：

- [`inbox-organizer`](./skills/inbox-organizer/SKILL.md)：自动梳理 `Inbox.md` 中的碎片记录并生成归档提案。
- [`weekly-digest`](./skills/weekly-digest/SKILL.md)：汇总近 7 天更新的笔记生成周报提案。
- [`note-polisher`](./skills/note-polisher/SKILL.md)：优化排版、补全 Frontmatter 与双链引用并提交 Diff 审阅。

---

## 开发与测试

```bash
pnpm typecheck   # 全工作区 TypeScript 类型检查
pnpm test        # 运行核心引擎、提案、同步与适配器单元测试
pnpm build       # 构建 core / server / web 全部产物
```

## License

[MIT](./LICENSE) © 2026 lingyunQAQ
