<div align="center">

# MarkLoom

**本地优先、三端互通、Agent 原生的开源 Markdown 编辑器与展示器**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![CI](https://github.com/lingyunQAQ/markloom/actions/workflows/ci.yml/badge.svg)](https://github.com/lingyunQAQ/markloom/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-10b981.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-Ready-6366f1.svg)](https://modelcontextprotocol.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ed.svg)](./docker-compose.yml)

[English](./README.md) | **简体中文**

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/desktop-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/desktop-light.png" />
  <img alt="MarkLoom 桌面端工作台" src="./docs/images/desktop-light.png" width="100%" />
</picture>

</div>

---

**MarkLoom** 是面向 **AI Agent 协同与小团队项目规划** 的开源本地优先 Markdown 工作台：纯文本 `.md` 目录归你掌控，既能单机通过**坚果云 / 阿里云盘 / WebDAV** 跨端同步，也能一行 Docker 起**多用户协同服务器**；内置**无 Git 轻量线性提交图**看清每个 Agent 与人类改了什么、支持一键无损回滚，并提供手机端**全局「随手一记」**（零选择先丢想法，开工时再认领进对应项目）。

> **和 Obsidian / 思源笔记 / GitBook 有什么不同？**
> 1. **专为多 Agent 协同而生**：不再因为多个 AI 同时改本地文档变成黑盒，可按项目自由切换「放手直写自动提交」或「PR Diff 审阅」，线性图一眼追溯与一键回滚。
> 2. **个人单机 & 团队服务器双模式**：本地用靠网盘三向增量同步，和朋友联合开发时切 `--mode server` 或改一个 Docker 环境变量直接多人共享与 `409` 防覆盖。
> 3. **灵感零摩擦流转**：手机上想到新点子无需选文件夹直接丢入全局灵感池，回到电脑再一键认领立项成文档并上链。

---

## 核心差异点

| 维度 | 传统云笔记 | 纯本地编辑器 | **MarkLoom** |
| :--- | :---: | :---: | :---: |
| **开源与数据所有权** | 厂商私有数据库 | 本地 `.md` | **MIT 开源 + 纯本地 `.md` 文件夹** |
| **国内开箱即用云同步** | 绑定自家云 | 需折腾 Git/第三方插件 | **Manifest 增量同步（坚果云 / 阿里云盘 / WebDAV）** |
| **三端互通体验** | 原生支持 | 移动端体验较弱 | **桌面端 + 平板 + 手机 PWA + 局域网直连** |
| **AI Agent 安全协作** | 封闭式内置问答 | 直接改盘易覆写丢失 | **标准 MCP + `SKILL.md` + PR 式 Diff 审阅台** |

### 核心特性

- **多项目工作区隔离（Workspaces）**：按文件夹隔离不同开发项目的文档、线性提交图、变更提案与多云配置；支持以 `--workspaces <目录>` 自动发现多个项目或在本地模式挂载已有项目 `docs/` 目录。
- **双部署模式与多人协同（`local` / `server`）**：
  - **本地模式（默认）**：个人免登录直接运行，支持通过多云增量同步跨端与多 Agent 本地协同。
  - **服务器模式（`--mode server`）**：开箱内置多用户账号认证（`scrypt` + `HMAC-SHA256`）与项目级角色权限（`owner`/`editor`/`viewer`），服务端直接集中协同，保存时自动触发乐观锁（`409 Conflict`）并发防覆盖保护。
- **轻量文档提交引擎与线性历史图**：无需绑定系统 `git`，在 `.markloom/history/` 下以不可变快照链记录人类成员与各个 AI Agent 的每次改动与行级 Diff；支持扫描并归档外部脚本直接改盘的文件变动，支持一键无损回滚。
- **多 Agent 策略自由切换**：每个项目可独立切换 **「放手直写 · 自动提交」**（Agent 改完自动生成带身份徽章的提交节点，人随时按历史图回滚）或 **「PR 审阅保护」**（生成提案进审阅台人工合并）。
- **全局先丢后认领「随手一记」**：跨项目全局灵感池，手机或电脑上无需先选项目目录直接丢想法，准备开工时再一键认领到目标项目（追加到 `Inbox.md` 或直接立项建新 `.md` 文档）或直接删除。
- **本地优先、零厂商锁定**：纯文本 `.md` 存储，原生支持 YAML Frontmatter、双链 `[[WikiLink]]` 与反向链接、关键词与标签检索、文章大纲 TOC 平滑跳转。
- **Manifest 三向增量同步与全端自动同步**：不依赖递归遍历云盘目录（彻底规避阿里云盘 OpenAPI `429` 频控与传统 WebDAV 目录卡顿），通过 `.markloom-manifest.json` 哈希索引仅同步真正修改过的文件；支持**保存/移动/认领后自动触发增量同步（防抖 2 秒）**与**可调定时后台拉取**。
  - **并发冲突零丢数据**：两端同时编辑同一篇笔记时，保留本地版本并将远端版本另存为 `*.conflict-remote-YYYYMMDD-HHMMSS.md`。
  - **凭证本地严格隔离**：账号密码与 Token 仅存于 `<vault>/.markloom/sync-config.local.json`，同步引擎强制忽略 `.markloom/`，接口层全量脱敏。
- **Agent PR 式审阅工作台**：Agent 通过 stdio MCP 调用 `propose_edit` 提交整篇或按标题局部 Patch 提案，保存在 `.markloom/proposals/`。用户可在文档顶部内嵌横幅、PR Diff 审阅台或手机端一键批准或拒绝。
- **日常写作刚需完整闭环**：支持编辑区 `Ctrl+V` 粘贴或拖拽截图自动落盘至项目 `assets/` 并即刻渲染预览（严格拦截 SVG XSS）、侧栏/顶栏一键重命名与移动文档路径并记入提交历史、`localStorage` 自动草稿防误关与刷新增量恢复。
- **高颜值展示与按需性能**：支持 GFM 表格、带复制按钮的 `highlight.js` 代码卡片、`KaTeX` 数学公式、按需动态加载且随主题自动换肤的 `Mermaid` 流程图，以及 `DOMPurify` XSS 净化。

---

## 界面实拍

### V3 协同工作台实拍：线性提交历史 · 多人并发保护 · 手机端先丢后认领

| 线性提交图（区分 Agent / 人类 / 外部改盘） | 服务器多人协同 + `409` 防覆盖保护 |
| :---: | :---: |
| ![线性提交图](./docs/images/v3-history-graph.png) | ![服务器并发冲突保护](./docs/images/v3-server-conflict.png) |

| 桌面端 · 浅色（`Airy Modular Canvas`） | 桌面端 · 深色（`Linear Dark Studio`） |
| :---: | :---: |
| ![桌面端浅色](./docs/images/desktop-light.png) | ![桌面端深色](./docs/images/desktop-dark.png) |

### Agent PR Diff 审阅台（`1440×900` 主从双栏 + 智能折叠）

![PR Diff 审阅台](./docs/images/pr-diff-review.png)

### 移动端 PWA（`390×844` 全局随手一记先丢后认领 · 零横向溢出）

<p align="center">
  <img src="./docs/images/v3-mobile-inbox.png" alt="移动端全局随手一记" width="320" />
  &nbsp;&nbsp;
  <img src="./docs/images/mobile-pwa.png" alt="移动端阅读视图" width="320" />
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
| **万次提交链真实串行落盘（Pack + WAL）** | **10,000 次提交 `13.69 s`（`730.2 ops/s`）** | 目录恒定 **6 个文件 / `6.65 MB`**；冷加载总数 `0.37 ms`，尾部 30 条 `0.74 ms` |
| **万次全局灵感池热冷分片压测** | **10,000 次新增 `2.23 s`（`4,489 ops/s`）** | `10,000` 次认领归档 `4.53 s`；前 500 vs 后 500 次延迟恒定（`p50 = 0.19 ms`） |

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

### 方式零：GitHub Releases 一键下载（非开发者小白直接用）

无需安装 Node.js、pnpm 或 Android Studio，直接前往 [Releases 页面](https://github.com/lingyunQAQ/markloom/releases) 下载安装：

- **Windows 电脑端 (`MarkLoom-win-x64.exe`)**：单文件绿色便携版，双击运行自动在同目录创建 `workspaces/` 与示例项目并打开浏览器，同时输出手机局域网访问地址。
- **Android 手机端 (`MarkLoom-android.apk`)**：安装即可使用，支持 **双运行模式** ——
  1. **手机独立本地 + 云盘直连（无需连电脑/同一 Wi-Fi）**：随时本地写作与「随手一记」，配置坚果云 / WebDAV 后保存即自动三向增量同步，并支持后台定时拉取；
  2. **连接电脑 / 自建团队服务器**：输入桌面端局域网 IP 或公网团队地址实时协同，断网期间记录的「随手一记」在重新联网后自动补传。

### 方式一：Docker Compose 一键启动（推荐服务器部署）

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
docker compose up -d --build
```

默认以本地多工作区模式运行在 `http://127.0.0.1:3456`，数据持久化在 `./workspaces`。若需开启**多人协同服务器模式**，只需在 `docker-compose.yml` 中将 `MARKLOOM_MODE: server` 即可重启生效。

### 方式二：从源码本地构建运行（Node `>= 22` + pnpm `>= 9`）

### 1. 克隆、安装与构建

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
pnpm install
pnpm build
```

> **Windows PowerShell 提示**：如果系统执行策略限制直接运行 `pnpm.ps1`，请改用 `pnpm.cmd install`、`pnpm.cmd build` 与 `pnpm.cmd start`。

### 2. 启动服务（本地模式 / 多项目 / 服务器多人协同）

```bash
# 1) 默认单库本地模式（加载 ./demo-vault，访问 http://127.0.0.1:3456）
pnpm start

# 2) 多项目工作区本地模式（每个子目录独立隔离一个项目）
node packages/server/dist/cli.js serve \
  --workspaces /path/to/your-projects \
  --host 0.0.0.0 \
  --port 3456

# 3) 服务器多用户协同模式（支持多账号登录与项目权限，无需云盘）
node packages/server/dist/cli.js serve \
  --mode server \
  --workspaces /path/to/team-projects \
  --host 0.0.0.0 \
  --port 3456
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
| `list_workspaces` | 列出所有可用项目工作区及其 Agent 写入策略 |
| `list_notes` | 列出指定项目工作区中所有笔记的元数据 |
| `search_notes` | 按关键词或标签全文检索并定位命中行 |
| `read_note` | 读取单篇原文、`contentHash`（乐观锁）、Frontmatter、TOC 与双链 |
| `write_note` | 按目标项目策略执行直写上链或转提案，并带 `expectedHash` 并发冲突保护 |
| `propose_edit` | 显式提交 `create` / `update` / `patch_section` 变更提案，等待 Diff 审阅 |
| `list_history` / `read_commit` | 查询项目线性提交历史与单次提交多文件 Diff，方便多 Agent 协同感知 |
| `list_global_inbox` / `capture_idea` / `claim_idea` | 读取全局「随手一记」、零选择丢入灵感、或认领到指定项目并上链 |
| `append_inbox` | 向指定项目 `Inbox.md` 追加带时间戳的记录并记入历史 |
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
