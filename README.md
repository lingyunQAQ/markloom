<div align="center">

# MarkLoom

**Local-First, Cross-Platform, Agent-Native Markdown Editor & Knowledge Viewer**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![CI](https://github.com/lingyunQAQ/markloom/actions/workflows/ci.yml/badge.svg)](https://github.com/lingyunQAQ/markloom/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-10b981.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-Ready-6366f1.svg)](https://modelcontextprotocol.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ed.svg)](./docker-compose.yml)

**English** | [简体中文](./README.zh-CN.md)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/desktop-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/desktop-light.png" />
  <img alt="MarkLoom Desktop Workspace" src="./docs/images/desktop-light.png" width="100%" />
</picture>

</div>

---

**MarkLoom** is a local-first, cross-platform, AI-agent-native Markdown workbench for solo builders and small dev teams: keep plain `.md` folders in your own hands, sync across devices via **Jianguoyun / AliyunPan / WebDAV**, or spin up a **multi-user collaborative server** with one Docker command—complete with a **zero-Git linear commit graph**, per-project Agent write/review policies, and a **zero-friction global idea pool**.

> **How is MarkLoom different from Obsidian, SiYuan, or GitBook?**
> 1. **Built for Multi-Agent Collaboration**: Never lose track of what multiple AI agents changed—toggle between **Auto-Commit** and **PR Diff Review** per project, inspect every author on a linear timeline, and roll back non-destructively in one click.
> 2. **Solo Local & Team Server Modes**: Sync solo across devices over cloud drives, or switch to `--mode server` / Docker to share project docs with teammates with built-in accounts and optimistic-locking `409 Conflict` protection.
> 3. **Capture First, Organize When Ready**: Drop rough thoughts on your phone without picking a project folder; claim them straight into any workspace (`Inbox.md` or a new note) when you start working.

---

## Why MarkLoom?

| Capability | Cloud Note Apps | Plain Local Editors | **MarkLoom** |
| :--- | :---: | :---: | :---: |
| **100% Open Source & Local Files** | Proprietary DB | Local `.md` | **Open-source MIT + plain `.md` files** |
| **Zero-Server Multi-Cloud Sync** | Vendor lock-in | Manual Git / plugins | **Manifest 3-way sync (Jianguoyun / AliyunPan / WebDAV)** |
| **Cross-Device Access** | Built-in | Weak on mobile | **Responsive Desktop + Tablet + Mobile PWA + LAN mode** |
| **Safe AI Agent Collaboration** | Closed black-box Q&A | Direct disk overwrite risk | **MCP Server + `SKILL.md` + PR-style Diff Approval** |

### Key Highlights

- **Isolated Project Workspaces**: Separate notes, commit timelines, proposals, and sync settings per project folder. Auto-discovers sub-folders under `--workspaces <dir>` or mounts existing `docs/` folders locally.
- **Dual Deployment Modes (`local` / `server`)**:
  - **Local Mode (default)**: Zero-login local workbench with multi-cloud sync and multi-agent collaboration.
  - **Server Mode (`--mode server`)**: Built-in multi-user authentication (`scrypt` + `HMAC-SHA256`) and per-workspace roles (`owner`/`editor`/`viewer`) with optimistic-locking `409 Conflict` protection—no cloud drive required.
- **Lightweight Linear Commit Engine**: Tracks immutable snapshots in `.markloom/history/` without touching `.git/` or requiring system `git`, attributing every edit to specific human collaborators or AI agents, capturing external disk edits, and supporting one-click non-destructive rollbacks.
- **Per-Workspace Agent Policy**: Toggle freely between **Auto-Commit** (agents write directly and append commits to the linear timeline) and **PR Review** (agents stage line-level diff proposals for approval).
- **Zero-Friction Global Idea Pool**: Capture thoughts from mobile or desktop without picking a project folder first; later claim ideas directly into a workspace (`Inbox.md` or a new note) or discard them.
- **Local-First & Zero Lock-In**: Every note stays as standard UTF-8 Markdown with YAML frontmatter, `[[WikiLinks]]`, backlinks, full-text/tag search, and table of contents.
- **Manifest 3-Way Incremental & Auto Sync**: Instead of recursively listing remote folders (which triggers `429 Too Many Requests` rate limits on AliyunPan and slows down WebDAV), MarkLoom tracks file SHA-256 hashes in `.markloom-manifest.json` and only transfers changed notes—complete with **auto-sync on save/move/claim** and configurable periodic background pull.
  - **Conflict Safety**: Concurrent edits on two devices never overwrite data—MarkLoom keeps your local copy and saves the remote version as `*.conflict-remote-YYYYMMDD-HHMMSS.md`.
  - **Credential Isolation**: Secrets live strictly inside `<vault>/.markloom/sync-config.local.json` (excluded from sync and masked in all API responses).
- **Agent-Native PR Review**: Agents call `propose_edit` over stdio MCP to create line-level diff proposals stored in `.markloom/proposals/`. Review and approve/reject from the inline document banner, the dedicated PR Diff workbench, or your phone.
- **Everyday Writing Essentials**: Paste (`Ctrl+V`) or drag-and-drop screenshots directly into the editor to save under `assets/` and preview inline (SVG blocked against XSS), rename/move notes with automatic commit tracking, and recover unsaved drafts automatically via `localStorage` protection.
- **Rich Markdown Rendering**: GFM tables, `highlight.js` code cards with copy button, `KaTeX` equations, lazy-loaded `Mermaid` diagrams (auto-adapting to light/dark themes), and `DOMPurify` XSS sanitization.

---

## Screenshots & Views

### V3 Collaboration Highlights: Linear Commit Timeline · Server Conflict Safety · Mobile Capture

| Linear Commit Timeline (Agents, Humans & External Edits) | Multi-User Server Mode + `409` Conflict Guard |
| :---: | :---: |
| ![Linear History Graph](./docs/images/v3-history-graph.png) | ![Server Conflict Banner](./docs/images/v3-server-conflict.png) |

| Desktop · Light (`Airy Modular Canvas`) | Desktop · Dark (`Linear Dark Studio`) |
| :---: | :---: |
| ![Desktop Light](./docs/images/desktop-light.png) | ![Desktop Dark](./docs/images/desktop-dark.png) |

### Agent PR Diff Workbench (`1440×900` Dual-Pane)

![PR Diff Review](./docs/images/pr-diff-review.png)

### Mobile PWA (`390×844` Global Idea Capture & Claim · Zero Horizontal Overflow)

<p align="center">
  <img src="./docs/images/v3-mobile-inbox.png" alt="Mobile Global Inbox" width="320" />
  &nbsp;&nbsp;
  <img src="./docs/images/mobile-pwa.png" alt="Mobile PWA" width="320" />
</p>

---

## Empirical Benchmarks

Measured locally on **Windows 11 (`win32 x64`), Node `v24.13.0`** against production builds (`packages/server/dist/cli.js` & `packages/web/dist`) with headless Chrome and real filesystem vaults:

| Benchmark | Measured Result | Notes |
| :--- | :--- | :--- |
| **200-Note Incremental Sync (2 files changed)** | **4 remote calls** (`24.2 ms` push / `24.5 ms` pull) | Down from `202` calls on initial 200-note sync (~98% API call reduction via `CountingMemoryAdapter`) |
| **Bundle & Lazy Mermaid Optimization** | Main JS `1,659.69 kB` (gzip `527.58 kB`) | Down 27.6% from `2,293 kB`; first-load transfer `1.72 MB` (`-26.5%`) |
| **Chrome Cold Load (5 runs, `1440×900`)** | TTFB `0.8–1.8 ms`, DCL `88.7–95.4 ms`, FCP `136–140 ms` | Full ready with lazy Mermaid SVG + KaTeX: `359–433 ms`; `0` console/network errors |
| **Responsive Viewport Checks** | `1440×900`, `1280×800`, `390×844` | `scrollWidth === clientWidth` across all 3 viewports (`0` horizontal overflow) |
| **CLI Server Cold Start (5 runs)** | `p50 = 347.0 ms` (`min 334.9 ms`, `max 370.4 ms`) | Measured from `spawn` until `GET /api/health` returns `200` |
| **REST API Latency (200-note vault, 50 reqs)** | `readNote` `p50 = 16.28 ms`, `writeNote` `p50 = 0.97 ms` | Proposal create + approve roundtrip: `p50 = 2.75 ms` |
| **MCP stdio Latency (200-note vault, 50 calls)** | Cold init `336.16 ms`; `propose_edit` `p50 = 1.43 ms` | `list_notes` `p50 = 21.02 ms`, `search_notes` `p50 = 16.39 ms` |
| **10,000 Serial Commits (Pack + WAL Engine)** | **10,000 commits in `13.69 s` (`730.2 ops/s`)** | Constant **6 history files / `6.65 MB`**; cold count `0.37 ms`, tail 30-commit page `0.74 ms` |
| **10,000 Global Inbox Captures & Claims** | **10,000 adds in `2.23 s` (`4,489 ops/s`)** | `10,000` claims archived in `4.53 s`; flat tail latency (`p50 = 0.19 ms`) |

---

## Architecture & Monorepo Layout

```mermaid
flowchart LR
    Disk["Local Markdown Vault (*.md)"] <--> Core["@markloom/core (Vault / Proposals / SyncEngine)"]
    Core <-->|Manifest 3-Way Sync| Cloud["Jianguoyun WebDAV / AliyunPan / NAS"]
    Core <--> Server["@markloom/server (Hono HTTP + MCP stdio)"]
    Server <--> Web["@markloom/web (Desktop / Tablet / Mobile PWA)"]
    Server <-->|MCP + SKILL.md| Agent["Claude Code / Cursor / Antigravity"]
```

```text
markloom/
├── packages/
│   ├── core/        # Vault CRUD, backlinks, path safety, PR proposals, Manifest 3-way sync & cloud adapters
│   ├── server/      # Hono REST API, Bearer token auth, static hosting, stdio MCP server & CLI
│   └── web/         # React + Vite adaptive 3-platform UI, KaTeX/Mermaid renderer & PWA shell
├── skills/          # Ready-to-use Agent SKILL.md workflows (inbox-organizer, weekly-digest, note-polisher)
├── workers/
│   └── aliyunpan-oauth/  # Open-source Cloudflare Worker for AliyunPan QR OAuth & token refresh
├── demo-vault/      # Built-in sample Markdown vault to try MarkLoom immediately
└── docs/images/     # Empirical screenshots
```

---

## Quick Start

### Option 0: Prebuilt Releases (Zero Setup for Non-Developers)

Download ready-to-run installers directly from [GitHub Releases](https://github.com/lingyunQAQ/markloom/releases) — no Node.js, pnpm, or Android Studio needed:

- **Windows Portable App (`MarkLoom-win-x64.exe`)**: Single-file executable. Double-click to initialize a `./workspaces` directory with a sample project, open the browser UI automatically, and print LAN URLs for mobile access.
- **Android APK (`MarkLoom-android.apk`)**: Install and run in **two modes** —
  1. **Standalone Mobile + Direct Cloud Sync (no computer or LAN needed)**: Write notes and capture global ideas anywhere; once configured with Jianguoyun / WebDAV, saves trigger automatic 3-way incremental sync plus background periodic pulls.
  2. **Remote Desktop / Team Server Mode**: Connect over LAN or public HTTPS URL for live team collaboration, with automatic offline queue capture & flush for quick ideas.

### Option 1: Docker Compose (Recommended for Self-Hosting)

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
docker compose up -d --build
```

Runs by default in multi-workspace local mode on `http://127.0.0.1:3456` with workspaces persisted in `./workspaces`. To enable **multi-user team server mode**, set `MARKLOOM_MODE: server` in `docker-compose.yml`.

### Option 2: Build from Source (Node `>= 22` + pnpm `>= 9`)

### 1. Clone, Install & Build

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
pnpm install
pnpm build
```

> **Windows PowerShell note**: If PowerShell execution policy blocks `pnpm.ps1`, run `pnpm.cmd install`, `pnpm.cmd build`, and `pnpm.cmd start`.

### 2. Start the Server (Local, Multi-Workspace, or Team Server Mode)

```bash
# 1) Single-vault local mode with ./demo-vault on http://127.0.0.1:3456
pnpm start

# 2) Multi-project local workspaces (each subfolder becomes an isolated project)
node packages/server/dist/cli.js serve \
  --workspaces /path/to/your-projects \
  --host 0.0.0.0 \
  --port 3456

# 3) Multi-user collaborative server mode (accounts & workspace permissions)
node packages/server/dist/cli.js serve \
  --mode server \
  --workspaces /path/to/team-projects \
  --host 0.0.0.0 \
  --port 3456
```

Open `http://127.0.0.1:3456` on desktop, or open the printed LAN IP on your phone/tablet over the same Wi-Fi and choose **Add to Home Screen** to install as a PWA.

---

## Cloud Sync Setup

Click **云同步 (Cloud Sync)** in the sidebar to configure any supported storage backend:

### Option A: Jianguoyun WebDAV (Recommended for Mainland China)

1. Log in to [Jianguoyun](https://www.jianguoyun.com/) → **Account Info → Security → Third-party App Management** → Generate an app-specific password.
2. In MarkLoom, select **坚果云 WebDAV** (endpoint pre-filled to `https://dav.jianguoyun.com/dav/`), enter your account email and app password, then click **Test Connection** → **Sync Now**.

### Option B: AliyunPan OpenAPI (QR Login)

To avoid embedding any `ClientSecret` inside the open-source client, MarkLoom includes a minimal, auditable Cloudflare Worker in [`workers/aliyunpan-oauth`](./workers/aliyunpan-oauth/README.md):

1. Create an application on the AliyunPan Open Platform to obtain your `ClientID` and `ClientSecret`.
2. Deploy your own proxy via `wrangler secret put` + `wrangler deploy` (or enter your credentials directly in the modal).
3. Click **获取扫码二维码 (Get QR Code)** and scan with the AliyunPan mobile app.

### Option C: Generic WebDAV

Compatible with NAS devices, **AList / OpenList**, **Nextcloud**, and standard WebDAV servers (with per-segment UTF-8 path encoding and recursive `MKCOL`).

---

## AI Agent Integration (MCP + Skills)

### 1. Connect MCP Server

Click **MCP 接入** in MarkLoom to copy the exact JSON snippet for your active vault, or add the following to **Claude Code**, **Cursor**, or **Antigravity**:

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

### 2. Exposed MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `list_workspaces` | List available project workspaces and their active Agent write policies |
| `list_notes` | List Markdown notes with metadata in a workspace |
| `search_notes` | Full-text and tag search returning matched lines |
| `read_note` | Read raw Markdown, `contentHash`, frontmatter, TOC headings, and backlinks |
| `write_note` | Write following workspace policy (`auto_commit` or `review`) with `expectedHash` conflict protection |
| `propose_edit` | Explicitly file `create`, `update`, or `patch_section` change proposals |
| `list_history` / `read_commit` | Inspect linear commit history and multi-file diffs across humans and agents |
| `list_global_inbox` / `capture_idea` / `claim_idea` | Read, zero-friction capture, and claim global inbox ideas into projects |
| `append_inbox` | Append timestamped notes to a workspace `Inbox.md` and record a commit |
| `list_proposals` | Inspect pending, approved, or rejected proposals |

### 3. Built-In Agent Skills (`skills/`)

- [`inbox-organizer`](./skills/inbox-organizer/SKILL.md): Triages captured fragments in `Inbox.md` and files structured note proposals.
- [`weekly-digest`](./skills/weekly-digest/SKILL.md): Summarizes notes updated in the last 7 days into a weekly digest proposal.
- [`note-polisher`](./skills/note-polisher/SKILL.md): Refines formatting, YAML frontmatter, and `[[WikiLinks]]` via minimal section-level diffs.

---

## Development & Verification

```bash
pnpm typecheck   # Build core declarations + strict TypeScript check across all packages
pnpm test        # Run Vitest unit & integration suites (Vault, Proposals, 3-way Sync, WebDAV & AliyunPan adapters)
pnpm build       # Build @markloom/core, @markloom/server, and @markloom/web
```

## License

[MIT](./LICENSE) © 2026 [lingyunQAQ](https://github.com/lingyunQAQ)
