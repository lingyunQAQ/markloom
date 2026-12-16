import { diffLines } from 'diff';

export interface HeadingItem {
  level: number;
  text: string;
  line: number;
}

export interface FrontmatterResult {
  data: Record<string, string | string[]>;
  body: string;
  raw?: string;
}

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged';
  value: string;
}

export interface LineDiffSummary {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
}

/**
 * 解析 Markdown 顶部的 YAML 风格 Frontmatter。
 * 支持基础键值对与数组语法（`[a, b]` 或 `- item`）。
 */
export function parseFrontmatter(content: string): FrontmatterResult {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {}, body: content };
  }

  const endIndex = normalized.indexOf('\n---\n', 4);
  const endAtTail = normalized.endsWith('\n---') ? normalized.length - 4 : -1;
  const closePos = endIndex !== -1 ? endIndex : endAtTail;
  if (closePos === -1) {
    return { data: {}, body: content };
  }

  const rawYaml = normalized.slice(4, closePos);
  const bodyStart = endIndex !== -1 ? closePos + 5 : normalized.length;
  const body = normalized.slice(bodyStart);

  const data: Record<string, string | string[]> = {};
  const lines = rawYaml.split('\n');
  let currentArrayKey: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    if (currentArrayKey && line.startsWith('- ')) {
      const existing = data[currentArrayKey];
      const item = stripQuotes(line.slice(2).trim());
      if (Array.isArray(existing)) {
        existing.push(item);
      } else {
        data[currentArrayKey] = [item];
      }
      continue;
    }

    currentArrayKey = null;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }

    const key = line.slice(0, colonIdx).trim();
    const rawVal = line.slice(colonIdx + 1).trim();

    if (!rawVal) {
      data[key] = [];
      currentArrayKey = key;
      continue;
    }

    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1).trim();
      data[key] = inner
        ? inner
            .split(',')
            .map((s) => stripQuotes(s.trim()))
            .filter(Boolean)
        : [];
      continue;
    }

    data[key] = stripQuotes(rawVal);
  }

  return { data, body, raw: rawYaml };
}

function stripQuotes(val: string): string {
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    return val.slice(1, -1);
  }
  return val;
}

/**
 * 提取 Markdown 标题大纲，自动跳过围栏代码块内部行。
 */
export function extractHeadings(content: string): HeadingItem[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const headings: HeadingItem[] = [];
  let inFence = false;
  let fenceChar = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) {
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      headings.push({
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
        line: i + 1,
      });
    }
  }

  return headings;
}

/**
 * 提取 `[[目标笔记]]` 或 `[[目标笔记|别名]]` 双链，去重后返回目标名列表。
 */
export function extractWikiLinks(content: string): string[] {
  const links = new Set<string>();
  const regex = /\[\[([^\]|\r\n]+)(?:\|[^\]\r\n]+)?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const target = match[1].trim();
    if (target) {
      links.add(target);
    }
  }
  return Array.from(links);
}

/**
 * 按标题文本精准替换某一章节的内容（从该标题行到下一个同级或更高级标题之前）。
 * 若未找到目标标题且 appendIfMissing 为 true，则在文末追加新章节；否则抛出错误。
 */
export function patchSection(
  content: string,
  heading: string,
  newBody: string,
  options: { appendIfMissing?: boolean; defaultLevel?: number } = {}
): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const targetNormalized = heading.trim().replace(/^#{1,6}\s+/, '').toLowerCase();

  let inFence = false;
  let fenceChar = '';
  let startIdx = -1;
  let targetLevel = 0;
  let endIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) {
      continue;
    }

    const m = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (!m) {
      continue;
    }

    const level = m[1].length;
    const text = m[2].trim().toLowerCase();

    if (startIdx === -1) {
      if (text === targetNormalized) {
        startIdx = i;
        targetLevel = level;
      }
    } else if (level <= targetLevel) {
      endIdx = i;
      break;
    }
  }

  const trimmedBody = newBody.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');

  if (startIdx === -1) {
    if (!options.appendIfMissing) {
      throw new Error(`未找到目标标题章节: ${heading}`);
    }
    const level = Math.min(6, Math.max(1, options.defaultLevel ?? 2));
    const prefix = content.trimEnd();
    const headingLine = `${'#'.repeat(level)} ${heading.trim().replace(/^#{1,6}\s+/, '')}`;
    const appended = prefix
      ? `${prefix}\n\n${headingLine}\n\n${trimmedBody}\n`
      : `${headingLine}\n\n${trimmedBody}\n`;
    return appended.replace(/\n/g, eol);
  }

  const before = lines.slice(0, startIdx + 1);
  const after = lines.slice(endIdx);
  const sectionLines = trimmedBody ? ['', trimmedBody, ''] : [''];

  const merged = [...before, ...sectionLines, ...after].join('\n');
  return merged.replace(/\n{3,}$/, '\n').replace(/\n/g, eol);
}

/**
 * 计算两段文本的行级 Diff，返回逐行结构与增删统计。
 */
export function computeLineDiff(before: string, after: string): LineDiffSummary {
  const parts = diffLines(before.replace(/\r\n/g, '\n'), after.replace(/\r\n/g, '\n'));
  const lines: DiffLine[] = [];
  let addedCount = 0;
  let removedCount = 0;

  for (const part of parts) {
    const type: DiffLine['type'] = part.added
      ? 'added'
      : part.removed
        ? 'removed'
        : 'unchanged';

    const rawLines = part.value.split('\n');
    // 去掉末尾因 split 产生的空串
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }

    for (const line of rawLines) {
      lines.push({ type, value: line });
      if (type === 'added') addedCount++;
      if (type === 'removed') removedCount++;
    }
  }

  return { lines, addedCount, removedCount };
}
