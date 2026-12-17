import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  extractHeadings,
  extractWikiLinks,
  parseFrontmatter,
  type HeadingItem,
} from './markdown-utils.js';

export const IGNORED_DIR_NAMES = new Set(['.markloom', '.git', 'node_modules']);

export const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif']);

const MIME_BY_IMAGE_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

const EXT_BY_IMAGE_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function computeContentHash(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf-8').digest('hex');
}

export interface NoteMeta {
  path: string;
  title: string;
  tags: string[];
  size: number;
  updatedAt: string;
  wordCount: number;
  contentHash: string;
}

export interface NoteDetail extends NoteMeta {
  content: string;
  frontmatter: Record<string, string | string[]>;
  headings: HeadingItem[];
  links: string[];
  backlinks: string[];
}

export interface TreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  title?: string;
  children?: TreeNode[];
}

export interface SearchHit {
  path: string;
  title: string;
  tags: string[];
  matches: Array<{ line: number; text: string }>;
}

/**
 * 将相对路径规范化并校验安全边界，防止路径穿越与访问内部保留目录。
 */
export function resolveSafePath(vaultRoot: string, relPath: string): {
  absPath: string;
  relPosix: string;
} {
  if (!relPath || typeof relPath !== 'string') {
    throw new Error('文件路径不能为空');
  }
  if (relPath.includes('\0')) {
    throw new Error('文件路径包含非法空字节');
  }

  const normalizedInput = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (/^[a-zA-Z]:/.test(normalizedInput) || path.isAbsolute(relPath)) {
    throw new Error(`禁止使用绝对路径: ${relPath}`);
  }

  const segments = normalizedInput.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('文件路径不能为空');
  }

  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`禁止路径穿越: ${relPath}`);
    }
  }

  if (IGNORED_DIR_NAMES.has(segments[0])) {
    throw new Error(`禁止访问系统保留目录: ${segments[0]}`);
  }

  const relPosix = segments.join('/');
  const rootResolved = path.resolve(vaultRoot);
  const absPath = path.resolve(rootResolved, ...segments);

  if (absPath !== rootResolved && !absPath.startsWith(rootResolved + path.sep)) {
    throw new Error(`路径越界: ${relPath}`);
  }

  return { absPath, relPosix };
}

function normalizeTags(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((t) => t.trim()).filter(Boolean);
  }
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  // 统计中文字符数 + 英文/数字词数
  const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const words = trimmed
    .replace(/[\u4e00-\u9fff]/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
  return cjk + words;
}

function deriveTitle(relPosix: string, frontmatter: Record<string, string | string[]>, body: string): string {
  if (typeof frontmatter.title === 'string' && frontmatter.title.trim()) {
    return frontmatter.title.trim();
  }
  const h1 = body.match(/^#\s+(.+?)\s*$/m);
  if (h1?.[1]?.trim()) {
    return h1[1].trim();
  }
  return path.posix.basename(relPosix, path.posix.extname(relPosix));
}

function matchesWikiTarget(target: string, noteRelPosix: string): boolean {
  const cleanTarget = target.trim().replace(/\.md$/i, '').toLowerCase();
  const noteNoExt = noteRelPosix.replace(/\.md$/i, '').toLowerCase();
  const baseName = path.posix.basename(noteNoExt);
  return cleanTarget === noteNoExt || cleanTarget === baseName;
}

export class Vault {
  readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  async ensureRoot(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true });
  }

  private async walkMarkdownFiles(dirAbs: string, prefixPosix: string, acc: string[]): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dirAbs, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }

    for (const entry of entries) {
      if (IGNORED_DIR_NAMES.has(entry.name)) {
        continue;
      }
      const nextPosix = prefixPosix ? `${prefixPosix}/${entry.name}` : entry.name;
      const nextAbs = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        await this.walkMarkdownFiles(nextAbs, nextPosix, acc);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        acc.push(nextPosix);
      }
    }
  }

  async listNotes(): Promise<NoteMeta[]> {
    const relPaths: string[] = [];
    await this.walkMarkdownFiles(this.rootDir, '', relPaths);
    relPaths.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

    const metas: NoteMeta[] = [];
    for (const relPosix of relPaths) {
      const absPath = path.join(this.rootDir, ...relPosix.split('/'));
      const [stat, content] = await Promise.all([
        fs.stat(absPath),
        fs.readFile(absPath, 'utf-8'),
      ]);
      const { data, body } = parseFrontmatter(content);
      metas.push({
        path: relPosix,
        title: deriveTitle(relPosix, data, body),
        tags: normalizeTags(data.tags),
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
        wordCount: countWords(body),
        contentHash: computeContentHash(content),
      });
    }
    return metas;
  }

  async getTree(): Promise<TreeNode[]> {
    const notes = await this.listNotes();
    const root: TreeNode[] = [];

    for (const note of notes) {
      const parts = note.path.split('/');
      let currentLevel = root;
      let accPath = '';

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        accPath = accPath ? `${accPath}/${part}` : part;
        const isFile = i === parts.length - 1;

        if (isFile) {
          currentLevel.push({
            name: part,
            path: accPath,
            type: 'file',
            title: note.title,
          });
        } else {
          let dirNode = currentLevel.find((n) => n.type === 'dir' && n.name === part);
          if (!dirNode) {
            dirNode = {
              name: part,
              path: accPath,
              type: 'dir',
              children: [],
            };
            currentLevel.push(dirNode);
          }
          currentLevel = dirNode.children!;
        }
      }
    }

    const sortNodes = (nodes: TreeNode[]): void => {
      nodes.sort((a, b) => {
        if (a.type !== b.type) {
          return a.type === 'dir' ? -1 : 1;
        }
        return a.name.localeCompare(b.name, 'zh-Hans-CN');
      });
      for (const n of nodes) {
        if (n.children) sortNodes(n.children);
      }
    };
    sortNodes(root);
    return root;
  }

  async readRaw(relPath: string): Promise<string | null> {
    const { absPath } = resolveSafePath(this.rootDir, relPath);
    try {
      return await fs.readFile(absPath, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async readNote(relPath: string): Promise<NoteDetail> {
    const { absPath, relPosix } = resolveSafePath(this.rootDir, relPath);
    const [stat, content] = await Promise.all([
      fs.stat(absPath),
      fs.readFile(absPath, 'utf-8'),
    ]);

    const { data, body } = parseFrontmatter(content);
    const links = extractWikiLinks(content);

    // 扫描全库计算反向链接（Backlinks）
    const allPaths: string[] = [];
    await this.walkMarkdownFiles(this.rootDir, '', allPaths);
    const backlinks: string[] = [];

    for (const candidate of allPaths) {
      if (candidate === relPosix) continue;
      const candidateContent = await fs.readFile(
        path.join(this.rootDir, ...candidate.split('/')),
        'utf-8'
      );
      const candidateLinks = extractWikiLinks(candidateContent);
      if (candidateLinks.some((target) => matchesWikiTarget(target, relPosix))) {
        backlinks.push(candidate);
      }
    }

    return {
      path: relPosix,
      title: deriveTitle(relPosix, data, body),
      tags: normalizeTags(data.tags),
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      wordCount: countWords(body),
      contentHash: computeContentHash(content),
      content,
      frontmatter: data,
      headings: extractHeadings(content),
      links,
      backlinks,
    };
  }

  async writeNote(relPath: string, content: string): Promise<NoteMeta> {
    const { absPath, relPosix } = resolveSafePath(this.rootDir, relPath);
    if (!relPosix.toLowerCase().endsWith('.md')) {
      throw new Error('仅支持写入 .md Markdown 文件');
    }
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, content, 'utf-8');
    const stat = await fs.stat(absPath);
    const { data, body } = parseFrontmatter(content);
    return {
      path: relPosix,
      title: deriveTitle(relPosix, data, body),
      tags: normalizeTags(data.tags),
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
      wordCount: countWords(body),
      contentHash: computeContentHash(content),
    };
  }

  async deleteNote(relPath: string): Promise<boolean> {
    const { absPath } = resolveSafePath(this.rootDir, relPath);
    try {
      await fs.unlink(absPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  async renameNote(
    fromRelPath: string,
    toRelPath: string
  ): Promise<{ fromPath: string; toPath: string; content: string; meta: NoteMeta }> {
    const fromSafe = resolveSafePath(this.rootDir, fromRelPath);
    const toSafe = resolveSafePath(this.rootDir, toRelPath);

    if (!fromSafe.relPosix.toLowerCase().endsWith('.md') || !toSafe.relPosix.toLowerCase().endsWith('.md')) {
      throw new Error('源路径与目标路径都必须是 .md 文件');
    }
    if (fromSafe.relPosix === toSafe.relPosix) {
      throw new Error('目标路径与原路径相同');
    }

    const content = await this.readRaw(fromSafe.relPosix);
    if (content === null) {
      throw new Error(`找不到源笔记: ${fromSafe.relPosix}`);
    }
    const targetExisting = await this.readRaw(toSafe.relPosix);
    if (targetExisting !== null) {
      throw new Error(`目标笔记已存在，请换一个名称: ${toSafe.relPosix}`);
    }

    await fs.mkdir(path.dirname(toSafe.absPath), { recursive: true });
    await fs.rename(fromSafe.absPath, toSafe.absPath);
    const stat = await fs.stat(toSafe.absPath);
    const { data, body } = parseFrontmatter(content);

    return {
      fromPath: fromSafe.relPosix,
      toPath: toSafe.relPosix,
      content,
      meta: {
        path: toSafe.relPosix,
        title: deriveTitle(toSafe.relPosix, data, body),
        tags: normalizeTags(data.tags),
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
        wordCount: countWords(body),
        contentHash: computeContentHash(content),
      },
    };
  }

  async saveImageAsset(input: {
    buffer: Buffer;
    originalName?: string;
    mimeType?: string;
  }): Promise<{ relPath: string; fileName: string; size: number; mimeType: string }> {
    if (!input.buffer || input.buffer.length === 0) {
      throw new Error('图片内容不能为空');
    }
    if (input.buffer.length > MAX_IMAGE_BYTES) {
      throw new Error('单张图片大小不能超过 10 MB');
    }

    const mimeClean = input.mimeType?.split(';')[0]?.trim().toLowerCase() ?? '';
    const origExt = input.originalName ? path.extname(input.originalName).toLowerCase() : '';
    const ext = EXT_BY_IMAGE_MIME[mimeClean] || (ALLOWED_IMAGE_EXTS.has(origExt) ? origExt : '');
    if (!ext || !ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new Error('仅支持上传 PNG / JPG / GIF / WebP / AVIF 图片格式');
    }

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const rand = crypto.randomBytes(3).toString('hex');
    const fileName = `img_${stamp}_${rand}${ext}`;
    const relPath = `assets/${fileName}`;
    const { absPath } = resolveSafePath(this.rootDir, relPath);

    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, input.buffer);

    return {
      relPath,
      fileName,
      size: input.buffer.length,
      mimeType: MIME_BY_IMAGE_EXT[ext] ?? 'application/octet-stream',
    };
  }

  async readAsset(relAssetPath: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const { absPath, relPosix } = resolveSafePath(this.rootDir, relAssetPath);
    if (!relPosix.startsWith('assets/')) {
      throw new Error('仅允许读取 assets/ 目录下的资源文件');
    }
    const ext = path.posix.extname(relPosix).toLowerCase();
    if (!ALLOWED_IMAGE_EXTS.has(ext)) {
      throw new Error('不支持的图片资源格式');
    }
    try {
      const buffer = await fs.readFile(absPath);
      return {
        buffer,
        mimeType: MIME_BY_IMAGE_EXT[ext] ?? 'application/octet-stream',
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async searchNotes(options: { query?: string; tag?: string } = {}): Promise<SearchHit[]> {
    const q = options.query?.trim().toLowerCase() ?? '';
    const tagFilter = options.tag?.trim().toLowerCase() ?? '';

    const relPaths: string[] = [];
    await this.walkMarkdownFiles(this.rootDir, '', relPaths);

    const hits: SearchHit[] = [];
    for (const relPosix of relPaths) {
      const content = await fs.readFile(
        path.join(this.rootDir, ...relPosix.split('/')),
        'utf-8'
      );
      const { data, body } = parseFrontmatter(content);
      const tags = normalizeTags(data.tags);
      const title = deriveTitle(relPosix, data, body);

      if (tagFilter && !tags.some((t) => t.toLowerCase() === tagFilter)) {
        continue;
      }

      if (!q) {
        hits.push({ path: relPosix, title, tags, matches: [] });
        continue;
      }

      const matches: Array<{ line: number; text: string }> = [];
      const lines = content.replace(/\r\n/g, '\n').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(q)) {
          matches.push({ line: i + 1, text: lines[i].trim().slice(0, 160) });
          if (matches.length >= 8) break;
        }
      }

      const pathOrTitleMatched =
        relPosix.toLowerCase().includes(q) || title.toLowerCase().includes(q);
      if (pathOrTitleMatched || matches.length > 0) {
        hits.push({ path: relPosix, title, tags, matches });
      }
    }

    return hits;
  }

  async appendInbox(entry: string, source = 'web'): Promise<NoteMeta> {
    const cleanEntry = entry.trim();
    if (!cleanEntry) {
      throw new Error('Inbox 条目不能为空');
    }

    const existing = await this.readRaw('Inbox.md');
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const bullet = `- [${stamp}] \`(${source})\` ${cleanEntry}`;

    const baseContent =
      existing ??
      `---\ntitle: Inbox 灵感收件箱\ntags: [Inbox]\n---\n\n# Inbox 灵感收件箱\n`;

    const separator = baseContent.endsWith('\n') ? '' : '\n';
    const nextContent = `${baseContent}${separator}${bullet}\n`;
    return this.writeNote('Inbox.md', nextContent);
  }
}
