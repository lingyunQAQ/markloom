#!/usr/bin/env node
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { AuthManager, WorkspaceManager } from '@markloom/core';
import { createMarkLoomApp, type EmbeddedWebAsset, type ServerDeployMode } from './app.js';
import { startMcpStdioServer } from './mcp.js';

declare const __dirname: string | undefined;

interface EmbeddedGlobals {
  __MARKLOOM_EMBEDDED_WEB_ASSETS__?: Record<string, EmbeddedWebAsset>;
  __MARKLOOM_EMBEDDED_DEMO_VAULT__?: Record<string, string>;
}

function detectIsSea(): boolean {
  try {
    const seaMod = (
      process as unknown as {
        getBuiltinModule?: (id: string) => { isSea?: () => boolean } | undefined;
      }
    ).getBuiltinModule?.('node:sea');
    return Boolean(seaMod?.isSea?.());
  } catch {
    return false;
  }
}

interface ParsedArgs {
  command: 'serve' | 'mcp' | 'help';
  mode: ServerDeployMode;
  vault?: string;
  workspaces?: string;
  port: number;
  host: string;
  token?: string;
  agent?: string;
  adminUser?: string;
  adminPass?: string;
  noOpen?: boolean;
}

function parseCliArgs(argv: string[], isSea: boolean): ParsedArgs {
  const args = argv.slice(2);
  const first = args[0];
  let command: ParsedArgs['command'] = 'serve';
  let idx = 0;

  if (first === 'serve' || first === 'mcp') {
    command = first;
    idx = 1;
  } else if (first === '--help' || first === '-h' || first === 'help') {
    return { command: 'help', mode: 'local', port: 3456, host: '127.0.0.1' };
  }

  let mode: ServerDeployMode = process.env.MARKLOOM_MODE === 'server' ? 'server' : 'local';
  let vault = process.env.MARKLOOM_VAULT || undefined;
  let workspaces = process.env.MARKLOOM_WORKSPACES || undefined;
  let port = Number(process.env.MARKLOOM_PORT || 3456);
  let host = process.env.MARKLOOM_HOST || (isSea ? '0.0.0.0' : '127.0.0.1');
  let token = process.env.MARKLOOM_TOKEN || undefined;
  let agent = process.env.MARKLOOM_AGENT || undefined;
  let adminUser = process.env.MARKLOOM_ADMIN_USER || undefined;
  let adminPass = process.env.MARKLOOM_ADMIN_PASS || undefined;
  let noOpen = process.env.MARKLOOM_NO_OPEN === '1';

  for (let i = idx; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--help' || flag === '-h') {
      command = 'help';
      break;
    }
    if (flag === '--no-open') {
      noOpen = true;
    } else if (flag === '--mode' && args[i + 1]) {
      mode = args[++i] === 'server' ? 'server' : 'local';
    } else if (flag === '--vault' && args[i + 1]) {
      vault = args[++i];
    } else if (flag === '--workspaces' && args[i + 1]) {
      workspaces = args[++i];
    } else if (flag === '--port' && args[i + 1]) {
      port = Number(args[++i]);
    } else if (flag === '--host' && args[i + 1]) {
      host = args[++i];
    } else if (flag === '--token' && args[i + 1]) {
      token = args[++i];
    } else if (flag === '--agent' && args[i + 1]) {
      agent = args[++i];
    } else if (flag === '--admin-user' && args[i + 1]) {
      adminUser = args[++i];
    } else if (flag === '--admin-pass' && args[i + 1]) {
      adminPass = args[++i];
    }
  }

  return {
    command,
    mode,
    vault: vault ? path.resolve(vault) : undefined,
    workspaces: workspaces ? path.resolve(workspaces) : undefined,
    port: Number.isFinite(port) && port > 0 ? port : 3456,
    host,
    token,
    agent,
    adminUser,
    adminPass,
    noOpen,
  };
}

async function seedSeaDemoWorkspaceIfEmpty(workspacesRoot: string): Promise<void> {
  const demoFiles = (globalThis as EmbeddedGlobals).__MARKLOOM_EMBEDDED_DEMO_VAULT__;
  await fs.mkdir(workspacesRoot, { recursive: true });
  const entries = await fs.readdir(workspacesRoot, { withFileTypes: true }).catch(() => []);
  const hasWorkspaceDir = entries.some(
    (entry) => entry.isDirectory() && !entry.name.startsWith('.')
  );
  if (hasWorkspaceDir || !demoFiles) return;

  const sampleDir = path.join(workspacesRoot, '示例项目-MarkLoom');
  for (const [relPath, base64] of Object.entries(demoFiles)) {
    const absTarget = path.join(sampleDir, relPath);
    await fs.mkdir(path.dirname(absTarget), { recursive: true });
    await fs.writeFile(absTarget, Buffer.from(base64, 'base64'));
  }
}

function openBrowserUrl(url: string): void {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '""', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // 忽略无图形界面环境下的打开浏览器错误
  }
}

function getLanAddresses(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const item of list) {
      if (item.family === 'IPv4' && !item.internal) {
        ips.push(item.address);
      }
    }
  }
  return ips;
}

function printHelp(): void {
  console.log(`MarkLoom CLI

用法:
  markloom serve [--mode local|server] [--workspaces <目录> | --vault <目录>] [--port 3456] [--host 127.0.0.1] [--token <密钥>]
  markloom mcp   [--workspaces <目录> | --vault <目录>] [--agent <名称>]

参数说明:
  --mode          运行模式：local（默认，本机免登录）或 server（多用户服务器协同模式）
  --workspaces    多项目工作区根目录（每个子文件夹自动成为一个隔离项目）
  --vault         单项目知识库目录（向后兼容，未指定 workspaces 时默认 ./demo-vault）
  --agent         MCP 模式下的默认 Agent 身份名称（便于线性提交图区分多个 Agent）
  --admin-user    server 模式首次启动自动创建管理员账号名
  --admin-pass    server 模式首次启动自动创建管理员密码（不会回显到日志）
`);
}

async function main(): Promise<void> {
  const isSea = detectIsSea();
  const parsed = parseCliArgs(process.argv, isSea);

  if (parsed.command === 'help') {
    printHelp();
    return;
  }

  const defaultSeaWorkspaces = isSea
    ? path.join(path.dirname(process.execPath), 'workspaces')
    : undefined;
  const workspacesRoot =
    parsed.workspaces ?? (parsed.vault ? undefined : defaultSeaWorkspaces);
  const singleVault = workspacesRoot ? undefined : (parsed.vault ?? path.resolve('./demo-vault'));

  if (isSea && workspacesRoot) {
    await seedSeaDemoWorkspaceIfEmpty(workspacesRoot);
  }

  const manager = workspacesRoot
    ? new WorkspaceManager({
        workspacesRoot,
        allowExternalPaths: parsed.mode === 'local',
      })
    : new WorkspaceManager({
        singleVaultDir: singleVault,
      });

  await manager.init();

  if (parsed.command === 'mcp') {
    await startMcpStdioServer({
      workspaceManager: manager,
      defaultAgentName: parsed.agent,
    });
    return;
  }

  if (parsed.mode === 'server' && parsed.adminUser && parsed.adminPass) {
    const auth = new AuthManager(manager.hubDataDir);
    if (!(await auth.hasAnyUser())) {
      const created = await auth.setupAdmin({
        username: parsed.adminUser,
        password: parsed.adminPass,
      });
      await manager.grantOwnerToAll(created.user);
      console.log(`  管理员初始化: 已创建管理员账号 ${created.user.username}`);
    }
  }

  const embeddedWebAssets = (globalThis as EmbeddedGlobals).__MARKLOOM_EMBEDDED_WEB_ASSETS__;
  const currentDir =
    typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
  const webDistDir = path.resolve(currentDir, '../../web/dist');
  const app = createMarkLoomApp({
    mode: parsed.mode,
    workspaceManager: manager,
    webDistDir,
    embeddedWebAssets,
    isSea,
    accessToken: parsed.token,
  });

  serve(
    {
      fetch: app.fetch,
      port: parsed.port,
      hostname: parsed.host,
    },
    (info) => {
      const list = manager.listWorkspaces();
      const localUrl = `http://127.0.0.1:${info.port}`;
      console.log(`\nMarkLoom 服务已启动 (${parsed.mode === 'server' ? '服务器协同模式' : '本地工作台模式'}):`);
      if (workspacesRoot) {
        console.log(`  多项目目录: ${workspacesRoot}（共 ${list.length} 个项目工作区）`);
      } else {
        console.log(`  知识库路径: ${singleVault}`);
      }
      console.log(`  本地访问:   ${localUrl}`);
      if (parsed.host === '0.0.0.0') {
        for (const ip of getLanAddresses()) {
          console.log(`  局域网访问: http://${ip}:${info.port}`);
        }
      }
      if (parsed.mode === 'server') {
        console.log(`  账号鉴权:   已开启服务器多用户协同认证`);
      } else if (parsed.token) {
        console.log(`  访问保护:   已开启 Token 鉴权`);
      }
      if (isSea && parsed.mode !== 'server' && !parsed.noOpen) {
        openBrowserUrl(localUrl);
      }
    }
  );
}

main().catch((err) => {
  console.error('[MarkLoom Fatal]', err);
  process.exit(1);
});
