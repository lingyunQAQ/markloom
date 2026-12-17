import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const webDistDir = path.join(rootDir, 'packages', 'web', 'dist');
const androidDir = path.join(rootDir, 'android');
const releaseDistDir = path.join(rootDir, 'release-dist');
const syncOnly = process.argv.includes('--sync-only');

function resolveCapCli() {
  const pkgPath = require.resolve('@capacitor/cli/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.cap;
  return path.resolve(path.dirname(pkgPath), relBin);
}

function patchAndroidManifest() {
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`未找到 AndroidManifest.xml: ${manifestPath}`);
  }
  let xml = fs.readFileSync(manifestPath, 'utf-8');
  if (!xml.includes('android.permission.INTERNET')) {
    xml = xml.replace(
      /<application/,
      '    <uses-permission android:name="android.permission.INTERNET" />\n    <application'
    );
  }
  if (!xml.includes('android:usesCleartextTraffic')) {
    xml = xml.replace(/<application\b/, '<application android:usesCleartextTraffic="true"');
  }
  fs.writeFileSync(manifestPath, xml, 'utf-8');
  console.log('[apk] 已确保 AndroidManifest.xml 允许局域网明文 HTTP 与网络权限');
}

function main() {
  if (!fs.existsSync(path.join(webDistDir, 'index.html'))) {
    throw new Error('未找到 packages/web/dist/index.html，请先运行 pnpm build');
  }

  const capCli = resolveCapCli();
  if (!fs.existsSync(androidDir)) {
    console.log('[apk] 正在初始化 Capacitor Android 工程...');
    execFileSync(process.execPath, [capCli, 'add', 'android'], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  }

  console.log('[apk] 正在同步 Web 构建产物到 Android 工程...');
  execFileSync(process.execPath, [capCli, 'sync', 'android'], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  patchAndroidManifest();

  if (syncOnly) {
    console.log('[apk] --sync-only 模式已完成 Capacitor 工程准备');
    return;
  }

  if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) {
    throw new Error(
      '未检测到 ANDROID_HOME / ANDROID_SDK_ROOT 环境变量，本机无法执行 Gradle 编译。请在已安装 Android SDK 的环境或 GitHub Actions release.yml 中构建 APK。'
    );
  }

  const gradlew = path.join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  if (process.platform !== 'win32') {
    fs.chmodSync(gradlew, 0o755);
  }

  console.log('[apk] 正在执行 Gradle assembleDebug 编译...');
  execFileSync(gradlew, ['assembleDebug', '--no-daemon'], {
    cwd: androidDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  const builtApk = path.join(
    androidDir,
    'app',
    'build',
    'outputs',
    'apk',
    'debug',
    'app-debug.apk'
  );
  if (!fs.existsSync(builtApk)) {
    throw new Error(`未找到编译产物: ${builtApk}`);
  }

  fs.mkdirSync(releaseDistDir, { recursive: true });
  const targetApk = path.join(releaseDistDir, 'MarkLoom-android.apk');
  fs.copyFileSync(builtApk, targetApk);

  const stat = fs.statSync(targetApk);
  const sha256 = createHash('sha256').update(fs.readFileSync(targetApk)).digest('hex');
  console.log(
    `[apk] 构建成功: ${targetApk} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)\n[apk] SHA-256: ${sha256}`
  );
}

main();
