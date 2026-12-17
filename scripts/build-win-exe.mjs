import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const webDistDir = path.join(rootDir, 'packages', 'web', 'dist');
const serverCliJs = path.join(rootDir, 'packages', 'server', 'dist', 'cli.js');
const demoVaultDir = path.join(rootDir, 'demo-vault');
const seaBuildDir = path.join(rootDir, 'scripts', '.sea-build');
const releaseDistDir = path.join(rootDir, 'release-dist');
const skipSmoke = process.argv.includes('--skip-smoke');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function collectFilesRecursively(baseDir, currentDir = baseDir, ignoreMarkloom = false) {
  const results = [];
  if (!fs.existsSync(currentDir)) return results;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (ignoreMarkloom && entry.name.startsWith('.markloom')) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(baseDir, full, ignoreMarkloom));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      results.push({ rel, full });
    }
  }
  return results;
}

async function runSmokeTest(exePath) {
  const tmpWorkspaces = fs.mkdtempSync(path.join(os.tmpdir(), 'markloom-exe-smoke-'));
  const port = 3479;
  const child = spawn(
    exePath,
    ['serve', '--port', String(port), '--host', '127.0.0.1', '--no-open', '--workspaces', tmpWorkspaces],
    {
      cwd: tmpWorkspaces,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  let logs = '';
  child.stdout?.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    logs += chunk.toString();
  });

  try {
    let healthy = false;
    let healthBody = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`EXE 进程提前退出 (code=${child.exitCode})\n${logs}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok) {
          healthBody = await res.json();
          if (healthBody?.ok) {
            healthy = true;
            break;
          }
        }
      } catch {
        // 服务尚在启动
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    if (!healthy) {
      throw new Error(`EXE HTTP 健康检查超时\n${logs}`);
    }
    if (healthBody.version !== '0.3.0') {
      throw new Error(`预期版本 0.3.0，实际返回: ${JSON.stringify(healthBody)}`);
    }

    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    const html = await htmlRes.text();
    if (!htmlRes.ok || !html.includes('MarkLoom') || !html.includes('<div id="root">')) {
      throw new Error(`内嵌前端页面响应异常: status=${htmlRes.status}, len=${html.length}`);
    }

    const sampleDir = path.join(tmpWorkspaces, '示例项目-MarkLoom');
    if (!fs.existsSync(sampleDir)) {
      throw new Error(`未检测到自动释放的示例项目目录: ${sampleDir}`);
    }

    console.log(`[smoke] PASSED: ${exePath} -> /api/health (${healthBody.version}), /, 示例项目-MarkLoom`);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => setTimeout(r, 400));
    }
    fs.rmSync(tmpWorkspaces, { recursive: true, force: true });
  }
}

async function main() {
  if (!fs.existsSync(path.join(webDistDir, 'index.html'))) {
    throw new Error('未找到 packages/web/dist/index.html，请先运行 pnpm build');
  }
  if (!fs.existsSync(serverCliJs)) {
    throw new Error('未找到 packages/server/dist/cli.js，请先运行 pnpm build');
  }

  fs.rmSync(seaBuildDir, { recursive: true, force: true });
  fs.mkdirSync(seaBuildDir, { recursive: true });
  fs.mkdirSync(releaseDistDir, { recursive: true });

  // 1. 收集前端静态产物与内置示例知识库
  const webAssets = {};
  for (const { rel, full } of collectFilesRecursively(webDistDir)) {
    const ext = path.extname(rel).toLowerCase();
    const mime = MIME_MAP[ext] || 'application/octet-stream';
    webAssets[`/${rel}`] = {
      mime,
      base64: fs.readFileSync(full).toString('base64'),
    };
  }

  const demoVault = {};
  for (const { rel, full } of collectFilesRecursively(demoVaultDir, demoVaultDir, true)) {
    demoVault[rel] = fs.readFileSync(full).toString('base64');
  }

  console.log(
    `[sea] 已收集内嵌资源：Web 文件 ${Object.keys(webAssets).length} 个，示例文档 ${Object.keys(demoVault).length} 个`
  );

  // 2. 分离 payload 模块，保证在 cli.ts main() 执行前挂载 globalThis
  const payloadPath = path.join(seaBuildDir, 'embedded-payload.mjs');
  fs.writeFileSync(
    payloadPath,
    `globalThis.__MARKLOOM_EMBEDDED_WEB_ASSETS__ = ${JSON.stringify(webAssets)};\nglobalThis.__MARKLOOM_EMBEDDED_DEMO_VAULT__ = ${JSON.stringify(demoVault)};\n`,
    'utf-8'
  );

  const entryPath = path.join(seaBuildDir, 'entry.mjs');
  const cliImportUrl = path.relative(seaBuildDir, serverCliJs).replace(/\\/g, '/');
  fs.writeFileSync(
    entryPath,
    `import './embedded-payload.mjs';\nimport '${cliImportUrl}';\n`,
    'utf-8'
  );

  // 3. esbuild 打包成单文件 CJS
  const bundlePath = path.join(seaBuildDir, 'bundle.cjs');
  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile: bundlePath,
    minify: false,
    banner: {
      js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
    },
    define: {
      'import.meta.url': '__importMetaUrl',
    },
  });

  // 4. 生成 Node SEA blob
  const seaBlobPath = path.join(seaBuildDir, 'sea-prep.blob');
  const seaConfigPath = path.join(seaBuildDir, 'sea-config.json');
  fs.writeFileSync(
    seaConfigPath,
    JSON.stringify(
      {
        main: bundlePath,
        output: seaBlobPath,
        disableExperimentalSEAWarning: true,
        useCodeCache: false,
      },
      null,
      2
    ),
    'utf-8'
  );

  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
    stdio: 'inherit',
  });

  // 5. 复制当前 Node.exe 并使用 postject 注入 SEA blob
  const exeName = process.platform === 'win32' ? 'MarkLoom-win-x64.exe' : 'MarkLoom-bin';
  const exePath = path.join(releaseDistDir, exeName);
  fs.copyFileSync(process.execPath, exePath);

  const postjectCli = path.join(path.dirname(require.resolve('postject')), 'cli.js');
  const postjectArgs = [
    postjectCli,
    exePath,
    'NODE_SEA_BLOB',
    seaBlobPath,
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    '--overwrite',
  ];
  if (process.platform === 'darwin') {
    postjectArgs.push('--macho-segment-name', 'NODE_SEA');
  }
  execFileSync(process.execPath, postjectArgs, { stdio: 'inherit' });

  const stat = fs.statSync(exePath);
  const sha256 = createHash('sha256').update(fs.readFileSync(exePath)).digest('hex');
  console.log(
    `[sea] 构建成功: ${exePath} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)\n[sea] SHA-256: ${sha256}`
  );

  if (!skipSmoke) {
    await runSmokeTest(exePath);
  }
}

main().catch((err) => {
  console.error('[build-win-exe ERROR]', err);
  process.exit(1);
});
