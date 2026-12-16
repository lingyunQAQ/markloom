<div align="center">

# MarkLoom

**Local-First, Cross-Platform, Agent-Native Markdown Editor & Knowledge Viewer**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22-10b981.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6.svg)](https://www.typescriptlang.org/)
[![MCP](https://img.shields.io/badge/MCP-Ready-6366f1.svg)](https://modelcontextprotocol.io/)

**English** | [简体中文](./README.zh-CN.md)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/desktop-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/images/desktop-light.png" />
  <img alt="MarkLoom Desktop Workspace" src="./docs/images/desktop-light.png" width="100%" />
</picture>

</div>

---

**MarkLoom** keeps your entire knowledge base as plain `.md` files in a local folder you own, syncs incrementally across desktop, web, and mobile PWA via **Jianguoyun WebDAV**, **AliyunPan OpenAPI**, or **any standard WebDAV server**, and provides an **MCP + Skills + PR-style Diff Review** workflow so AI agents can propose edits without ever silently overwriting your notes.

---

## Why MarkLoom?

| Capability | Cloud Note Apps | Plain Local Editors | **MarkLoom** |
| :--- | :---: | :---: | :---: |
| **100% Open Source & Local Files** | Proprietary DB | Local `.md` | **Open-source MIT + plain `.md` files** |
| **Zero-Server Multi-Cloud Sync** | Vendor lock-in | Manual Git / plugins | **Manifest 3-way sync (Jianguoyun / AliyunPan / WebDAV)** |
| **Cross-Device Access** | Built-in | Weak on mobile | **Responsive Desktop + Tablet + Mobile PWA + LAN mode** |
| **Safe AI Agent Collaboration** | Closed black-box Q&A | Direct disk overwrite risk | **MCP Server + `SKILL.md` + PR-style Diff Approval** |

### Key Highlights

- **Local-First & Zero Lock-In**: Every note stays as standard UTF-8 Markdown with YAML frontmatter, `[[WikiLinks]]`, backlinks, full-text/tag search, and table of contents.
- **Manifest 3-Way Incremental Sync**: Instead of recursively listing remote folders (which triggers `429 Too Many Requests` rate limits on AliyunPan and slows down WebDAV), MarkLoom tracks file SHA-256 hashes in `.markloom-manifest.json` and only transfers changed notes.
  - **Conflict Safety**: Concurrent edits on two devices never overwrite data—MarkLoom keeps your local copy and saves the remote version as `*.conflict-remote-YYYYMMDD-HHMMSS.md`.
  - **Credential Isolation**: Secrets live strictly inside `<vault>/.markloom/sync-config.local.json` (excluded from sync and masked in all API responses).
- **Agent-Native PR Review**: Agents call `propose_edit` over stdio MCP to create line-level diff proposals stored in `.markloom/proposals/`. Review and approve/reject from the inline document banner, the dedicated PR Diff workbench, or your phone.
- **Rich Markdown Rendering**: GFM tables, `highlight.js` code cards with copy button, `KaTeX` equations, lazy-loaded `Mermaid` diagrams (auto-adapting to light/dark themes), and `DOMPurify` XSS sanitization.

---

## Screenshots & Views

| Desktop · Light (`Airy Modular Canvas`) | Desktop · Dark (`Linear Dark Studio`) |
| :---: | :---: |
| ![Desktop Light](./docs/images/desktop-light.png) | ![Desktop Dark](./docs/images/desktop-dark.png) |

### Agent PR Diff Workbench (`1440×900` Dual-Pane)

![PR Diff Review](./docs/images/pr-diff-review.png)

### Mobile PWA (`390×844` Zero Horizontal Overflow)

<p align="center">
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

### Prerequisites

- **Node.js** `>= 22`
- **pnpm** `>= 9`

### 1. Clone, Install & Build

```bash
git clone https://github.com/lingyunQAQ/markloom.git
cd markloom
pnpm install
pnpm build
```

> **Windows PowerShell note**: If PowerShell execution policy blocks `pnpm.ps1`, run `pnpm.cmd install`, `pnpm.cmd build`, and `pnpm.cmd start`.

### 2. Start the Local Server

```bash
# Start with the bundled ./demo-vault on http://127.0.0.1:3456
pnpm start

# Or point to your own notes folder and enable LAN mobile access with token protection
node packages/server/dist/cli.js serve \
  --vault /path/to/your-notes \
  --host 0.0.0.0 \
  --port 3456 \
  --token your-secret-token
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
| `list_notes` | List all Markdown notes with path, title, tags, word count, and timestamp |
| `search_notes` | Full-text and tag search returning matched lines |
| `read_note` | Read raw Markdown, frontmatter, TOC headings, outgoing links, and backlinks |
| `propose_edit` | Submit `create`, `update`, or `patch_section` change proposals for human diff review |
| `append_inbox` | Append timestamped quick notes to `Inbox.md` |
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
