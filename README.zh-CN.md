<div align="center">

# MarkLoom

**本地优先、三端互通、Agent 原生的开源 Markdown 编辑器与展示器**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-10b981.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-Ready-6366f1.svg)](https://modelcontextprotocol.io/)

[English](./README.md) | **简体中文**

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/desktop-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/desktop-light.png" />
  <img alt="MarkLoom 桌面端工作台" src="./docs/images/desktop-light.png" width="100%" />
</picture>

</div>

---

**MarkLoom** 将所有笔记以纯正的 `.md` 文件保存在本地文件夹中，完全掌握在自己手上；通过 **坚果云 WebDAV / 阿里云盘 OpenAPI（扫码登录）/ 通用 WebDAV** 的 Manifest 三向增量同步实现桌面、Web 与移动端 PWA 互通；并提供 **MCP Server + Skills + PR 式 Diff 审阅工作台**，让 AI Agent 能够安全协作整理知识库而不直接覆盖原文。

---

## 核心差异点

| 维度 | 传统云笔记 | 纯本地编辑器 | **MarkLoom** |
| :--- | :---: | :---: | :---: |
| **开源与数据所有权** | 厂商私有数据库 | 本地 `.md` | **MIT 开源 + 纯本地 `.md` 文件夹** |
| **国内开箱即用云同步** | 绑定自家云 | 需折腾 Git/第三方插件 | **Manifest 增量同步（坚果云 / 阿里云盘 / WebDAV）** |
| **三端互通体验** | 原生支持 | 移动端体验较弱 | **桌面端 + 平板 + 手机 PWA + 局域网直连** |
| **AI Agent 安全协作** | 封闭式内置问答 | 直接改盘易覆写丢失 | **标准 MCP + `SKILL.md` + PR 式 Diff 审阅台** |

### 核心特性

- **本地优先、零厂商锁定**：纯文本 `.md` 存储，原生支持 YAML Frontmatter、双链 `[[WikiLink]]` 与反向链接、关键词与标签检索、文章大纲 TOC 平滑跳转。
- **Manifest 三向增量同步**：不依赖递归遍历云盘目录（彻底规避阿里云盘 OpenAPI `429` 频控与传统 WebDAV 目录卡顿），通过 `.markloom-manifest.json` 哈希索引仅同步真正修改过的文件。
  - **并发冲突零丢数据**：两端同时编辑同一篇笔记时，保留本地版本并将远端版本另存为 `*.conflict-remote-YYYYMMDD-HHMMSS.md`。
  - **凭证本地严格隔离**：账号密码与 Token 仅存于 `<vault>/.markloom/sync-config.local.json`，同步引擎强制忽略 `.markloom/`，接口层全量脱敏。
- **Agent PR 式审阅工作台**：Agent 通过 stdio MCP 调用 `propose_edit` 提交整篇或按标题局部 Patch 提案，保存在 `.markloom/proposals/`。用户可在文档顶部内嵌横幅、PR Diff 审阅台或手机端一键批准或拒绝。
- **高颜值展示与按需性能**：支持 GFM 表格、带复制按钮的 `highlight.js` 代码卡片、`KaTeX` 数学公式、按需动态加载且随主题自动换肤的 `Mermaid` 流程图，以及 `DOMPurify` XSS 净化。

---

## 界面实拍

| 桌面端 · 浅色（`Airy Modular Canvas`） | 桌面端 · 深色（`Linear Dark Studio`） |
| :---: | :---: |
| ![桌面端浅色](./docs/images/desktop-light.png) | ![桌面端深色](./docs/images/desktop-dark.png) |

### Agent PR Diff 审阅台（`1440×900` 主从双栏 + 智能折叠）

![PR Diff 审阅台](./docs/images/pr-diff-review.png)

### 移动端 PWA（`390×844` 零横向溢出）

<p align="center">
  <img src="./docs/images/mobile-pwa.png" alt="移动端视图" width="320" />
</p>

---

## 实测性能基准

以下数据均在 **Windows 11 (`win32 x64`)、Node `v24.13.0`** 环境下针对构建产物（`packages/server/dist/cli.js` 与 `packages/web/dist`）通过真实 Chrome 与文件系统实测得到：

| 测试项 | 实测结果 | 说明 |
| :--- | :--- | :--- |
| **200 篇大库增量同步（改动 2 篇）** | **仅 4 次远端请求**（推送 `24.2 ms` / 拉取 `24.5 ms`） | 首次全量同步 200 篇为 `202` 次请求，增量请求量减少约 **98%**（计次 `CountingMemoryAdapter`） |
| **Bundle 体积与 Mermaid 懒加载优化** | 主 JS `1,659.69 kB`（Gzip `527.58 kB`） | 较未拆包前（`2,293 kB`）减少 `27.6%`；首屏总传输降至 `1.72 MB`（`-26.5%`） |
| **Chrome 冷加载（5 次采样，`1440×900`）** | TTFB `0.8–1.8 ms`，DCL `88.7–95.4 ms`，FCP `136–140 ms` | 含按需拉取 Mermaid SVG + KaTeX 完整就绪：`359–433 ms`，`0` 报错 |
| **三端视口横向溢出校验** | `1440×900`、`1280×800`、`390×844` | 全部满足 `scrollWidth === clientWidth`（零横向滚动条） |
| **CLI `serve` 冷启动（5 次独立进程）** | `p50 = 347.0 ms`（最小 `334.9 ms`，最大 `370.4 ms`） | 从 `spawn` 到 `GET /api/health` 返回 `200` |
| **REST API 延迟（200 篇库，50 次请求）** | `readNote` `p50 = 16.28 ms`，`writeNote` `p50 = 0.97 ms` | 提案创建并批准合并闭环：`p50 = 2.75 ms` |
| **MCP stdio 往返（200 篇库，50 次调用）** | 冷初始化 `336.16 ms`；`propose_edit` `p50 = 1.43 ms` | `list_notes` `p50 = 21.02 ms`，`search_notes` `p50 = 16.39 ms` |

---

## 架构与目录结构

```mermaid
flowchart LR
    Disk["本地 Markdown 仓库 (*.md)"] <--> Core["@markloom/core (Vault / Proposals / SyncEngine)"]
    Core <-->|Manifest 三向增量同步| Cloud["坚果云 WebDAV / 阿里云盘 / NAS"]
    Core <--> Server["@markloom/server (Hono HTTP + MCP stdio)"]
    Server <--> Web["@markloom/web (桌面/平板/手机 PWA)"]
    Server <-->|MCP + SKILL.md| Agent["Claude Code / Cursor / Antigravity"]
```

```text
markloom/
├── packages/
│   ├── core/        # 知识库读写、反向链接、路径安全、PR 提案、Manifest 三向同步与多云适配器
│   ├── server/      # Hono REST API、Bearer Token 鉴权、静态托管、stdio MCP Server 与 CLI
│   └── web/         # React + Vite 三端自适应界面、KaTeX/Mermaid 展示器与 PWA
├── skills/          # 开箱即用的 Agent SKILL.md（inbox-organizer / weekly-digest / note-polisher）
├── workers/
│   └── aliyunpan-oauth/  # 开源透明的阿里云盘 OAuth 扫码中转 Cloudflare Worker
├── demo-vault/      # 内置中文演示知识库，启动即可体验全部功能
└── docs/images/     # 实机验证截图
```

---

## 快速开始

### 环境要求

- **Node.js** `>= 22`
- **pnpm** `>= 9`

### 1. 克隆、安装与构建

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
pnpm install
pnpm build
```

> **Windows PowerShell 提示**：如果系统执行策略限制直接运行 `pnpm.ps1`，请改用 `pnpm.cmd install`、`pnpm.cmd build` 与 `pnpm.cmd start`。

### 2. 启动本地服务

```bash
# 默认加载自带的 ./demo-vault，访问 http://127.0.0.1:3456
pnpm start

# 或指定自己的本地笔记目录，开启局域网手机访问与访问令牌保护
node packages/server/dist/cli.js serve \
  --vault /path/to/your-notes \
  --host 0.0.0.0 \
  --port 3456 \
  --token your-secret-token
```

桌面端打开 `http://127.0.0.1:3456`；同一 Wi-Fi 下手机可直接访问终端打印的局域网 IP，并选择「添加到主屏幕」作为 PWA 使用。

---

## 云同步配置指南

点击左侧边栏 **云同步** 即可配置并切换存储后端：

### 方式 A：坚果云 WebDAV（推荐入门）

1. 登录 [坚果云](https://www.jianguoyun.com/) 网页版 →「账户信息」→「安全选项」→「第三方应用管理」→ 生成第三方应用密码。
2. 在 MarkLoom 选择 **坚果云 WebDAV**（地址已预填 `https://dav.jianguoyun.com/dav/`），填入邮箱与**应用密码**，点击「测试连接」→「立即同步」。

### 方式 B：阿里云盘 OpenAPI（扫码登录）

为了不在开源客户端硬编码 `ClientSecret`，仓库内置了完全开源的 Cloudflare Worker 扫码中转脚本（见 [`workers/aliyunpan-oauth`](./workers/aliyunpan-oauth/README.md)）：

1. 在阿里云盘开放平台创建应用获取 `ClientID` 与 `ClientSecret`。
2. 按说明用 `wrangler secret put` 与 `wrangler deploy` 部署你自己的 Worker（或在设置面板直接填写自有密钥）。
3. 点击「获取扫码二维码」，使用阿里云盘 App 扫码完成授权。

### 方式 C：通用 WebDAV

兼容群晖/威联通 NAS、**AList / OpenList**、**Nextcloud** 等标准 WebDAV 服务（支持中文路径分段编码与逐级 `MKCOL`）。

---

## 接入 AI Agent（MCP + Skills）

### 1. 配置 MCP Server

点击 MarkLoom 左侧「**MCP 接入**」可一键复制针对当前知识库路径生成的 JSON，或写入 **Claude Code / Cursor / Antigravity** 配置：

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

### 2. 暴露的 MCP 工具

| 工具名 | 作用 |
| :--- | :--- |
| `list_notes` | 列出所有笔记的路径、标题、标签、字数与更新时间 |
| `search_notes` | 按关键词或标签全文检索并定位命中行 |
| `read_note` | 读取单篇原文、Frontmatter、TOC 大纲与出链/反向链接 |
| `propose_edit` | 提交 `create` / `update` / `patch_section` 变更提案，等待用户 Diff 审阅 |
| `append_inbox` | 向 `Inbox.md` 追加带时间戳的碎片记录 |
| `list_proposals` | 查询待审阅与历史变更提案 |

### 3. 内置配套 Skills（`skills/`）

- [`inbox-organizer`](./skills/inbox-organizer/SKILL.md)：梳理 `Inbox.md` 中的碎片记录并生成归档提案。
- [`weekly-digest`](./skills/weekly-digest/SKILL.md)：汇总近 7 天更新的笔记生成周报提案。
- [`note-polisher`](./skills/note-polisher/SKILL.md)：以最小章节级 Diff 润色排版、补全 Frontmatter 与 `[[双链]]`。

---

## 开发与测试

```bash
pnpm typecheck   # 构建 core 类型声明并全工作区 strict 类型检查
pnpm test        # 运行 Vitest 核心引擎、提案、三向同步与 WebDAV/阿里云盘适配器测试
pnpm build       # 构建 @markloom/core、@markloom/server 与 @markloom/web
```

## License

[MIT](./LICENSE) © 2026 [lingyunQAQ](https://github.com/lingyunQAQ)
