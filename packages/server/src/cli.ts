#!/usr/bin/env node
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Vault } from '@markloom/core';
import { createMarkLoomApp } from './app.js';
import { startMcpStdioServer } from './mcp.js';

interface ParsedArgs {
  command: 'serve' | 'mcp' | 'help';
  vault: string;
  port: number;
  host: string;
  token?: string;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const first = args[0];
  let command: ParsedArgs['command'] = 'serve';
  let idx = 0;

  if (first === 'serve' || first === 'mcp') {
    command = first;
    idx = 1;
  } else if (first === '--help' || first === '-h' || first === 'help') {
    return { command: 'help', vault: './demo-vault', port: 3456, host: '127.0.0.1' };
  }

  let vault = process.env.MARKLOOM_VAULT || './demo-vault';
  let port = Number(process.env.MARKLOOM_PORT || 3456);
  let host = process.env.MARKLOOM_HOST || '127.0.0.1';
  let token = process.env.MARKLOOM_TOKEN || undefined;

  for (let i = idx; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--help' || flag === '-h') {
      command = 'help';
      break;
    }
    if (flag === '--vault' && args[i + 1]) {
      vault = args[++i];
    } else if (flag === '--port' && args[i + 1]) {
      port = Number(args[++i]);
    } else if (flag === '--host' && args[i + 1]) {
      host = args[++i];
    } else if (flag === '--token' && args[i + 1]) {
      token = args[++i];
    }
  }

  return {
    command,
    vault: path.resolve(vault),
    port: Number.isFinite(port) && port > 0 ? port : 3456,
    host,
    token,
  };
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
  markloom serve [--vault <目录>] [--port 3456] [--host 127.0.0.1] [--token <密钥>]
  markloom mcp   [--vault <目录>]

说明:
  serve   启动本地 Web 编辑器、三端展示界面与多云同步服务
  mcp     启动标准 stdio MCP Server（供 Claude Code / Cursor / Antigravity 连接）
`);
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv);

  if (parsed.command === 'help') {
    printHelp();
    return;
  }

  const vault = new Vault(parsed.vault);
  await vault.ensureRoot();

  if (parsed.command === 'mcp') {
    await startMcpStdioServer(vault.rootDir);
    return;
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const webDistDir = path.resolve(currentDir, '../../web/dist');
  const app = createMarkLoomApp({
    vaultDir: vault.rootDir,
    webDistDir,
    accessToken: parsed.token,
  });

  serve(
    {
      fetch: app.fetch,
      port: parsed.port,
      hostname: parsed.host,
    },
    (info) => {
      console.log(`\nMarkLoom 服务已启动:`);
      console.log(`  知识库路径: ${vault.rootDir}`);
      console.log(`  本地访问:   http://127.0.0.1:${info.port}`);
      if (parsed.host === '0.0.0.0') {
        for (const ip of getLanAddresses()) {
          console.log(`  局域网访问: http://${ip}:${info.port}`);
        }
      }
      if (parsed.token) {
        console.log(`  访问保护:   已开启 Token 鉴权`);
      }
    }
  );
}

main().catch((err) => {
  console.error('[MarkLoom Fatal]', err);
  process.exit(1);
});
