import { describe, expect, it } from 'vitest';
import {
  computeLineDiff,
  extractHeadings,
  extractWikiLinks,
  parseFrontmatter,
  patchSection,
} from '../src/markdown-utils.js';

describe('markdown-utils', () => {
  it('parses frontmatter with inline array and multiline array', () => {
    const md = `---
title: 测试笔记
tags: [架构, 同步]
aliases:
  - alias-one
  - alias-two
---

# 正文标题`;

    const res = parseFrontmatter(md);
    expect(res.data.title).toBe('测试笔记');
    expect(res.data.tags).toEqual(['架构', '同步']);
    expect(res.data.aliases).toEqual(['alias-one', 'alias-two']);
    expect(res.body.trim()).toBe('# 正文标题');
  });

  it('extracts headings while ignoring fenced code blocks', () => {
    const md = `# 一级标题
\`\`\`bash
# 这是注释，不应该被识别为标题
echo hi
\`\`\`
## 二级标题
### 三级标题`;

    const headings = extractHeadings(md);
    expect(headings).toEqual([
      { level: 1, text: '一级标题', line: 1 },
      { level: 2, text: '二级标题', line: 6 },
      { level: 3, text: '三级标题', line: 7 },
    ]);
  });

  it('extracts wiki links with and without aliases', () => {
    const md = '参考 [[架构与同步原理]] 和 [[指南/接入 Agent 与 MCP|MCP指南]] 以及 [[架构与同步原理]]。';
    expect(extractWikiLinks(md)).toEqual(['架构与同步原理', '指南/接入 Agent 与 MCP']);
  });

  it('patches target section without altering sibling sections', () => {
    const md = `# 总览

旧总览内容

## 同步策略

旧同步说明

## 下一步

保留这段`;

    const patched = patchSection(md, '同步策略', '这是 **Manifest 增量同步** 新说明。');
    expect(patched).toContain('旧总览内容');
    expect(patched).not.toContain('旧同步说明');
    expect(patched).toContain('这是 **Manifest 增量同步** 新说明。');
    expect(patched).toContain('## 下一步\n\n保留这段');
  });

  it('computes line diff counts accurately', () => {
    const diff = computeLineDiff('a\nb\nc\n', 'a\nx\nc\nd\n');
    expect(diff.addedCount).toBe(2); // x, d
    expect(diff.removedCount).toBe(1); // b
  });
});
