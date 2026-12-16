import React, { useEffect, useMemo, useRef } from 'react';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js';
import 'highlight.js/styles/github-dark.css';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Marked } from 'marked';
import mermaid from 'mermaid';

interface MarkdownViewProps {
  content: string;
  theme: 'light' | 'dark';
  onOpenWikiLink?: (target: string) => void;
}

function stripFrontmatter(raw: string): string {
  const norm = raw.replace(/\r\n/g, '\n');
  if (!norm.startsWith('---\n')) return raw;
  const idx = norm.indexOf('\n---\n', 4);
  if (idx !== -1) return norm.slice(idx + 5);
  if (norm.endsWith('\n---')) return '';
  return raw;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function preprocessMarkdown(raw: string): {
  markdown: string;
  mathTokens: Map<string, string>;
} {
  const mathTokens = new Map<string, string>();
  let tokenSeq = 0;

  // 先切分围栏代码块，避免误处理代码块内部的 $ 与 [[]]
  const segments = raw.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  const processed = segments.map((seg, idx) => {
    if (idx % 2 === 1) {
      return seg;
    }

    let out = seg;

    // 块级公式 $$...$$
    out = out.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => {
      const key = `MARKLOOM_MATH_BLOCK_${tokenSeq++}_END`;
      try {
        const html = katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false });
        mathTokens.set(key, `<div class="katex-display-wrap">${html}</div>`);
      } catch {
        mathTokens.set(key, `<pre>${escapeHtml(expr)}</pre>`);
      }
      return `\n\n${key}\n\n`;
    });

    // 行内公式 $...$（避开行内反引号与金额 $100）
    const inlineParts = out.split(/(`[^`\n]+`)/g);
    out = inlineParts
      .map((part, pIdx) => {
        if (pIdx % 2 === 1) return part;
        let text = part.replace(/(?<!\\)\$([^\n$]+?)\$/g, (full, expr: string) => {
          if (/^\d/.test(expr.trim()) && !/[\\^_{}=+\-*/]/.test(expr)) {
            return full;
          }
          const key = `MARKLOOM_MATH_INLINE_${tokenSeq++}_END`;
          try {
            const html = katex.renderToString(expr.trim(), {
              displayMode: false,
              throwOnError: false,
            });
            mathTokens.set(key, html);
          } catch {
            mathTokens.set(key, escapeHtml(full));
          }
          return key;
        });

        // 转换 [[双链]]
        text = text.replace(/\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]+))?\]\]/g, (_, target: string, alias?: string) => {
          const t = target.trim();
          const label = (alias ?? t).trim();
          return `[${label}](wikilink://${encodeURIComponent(t)})`;
        });
        return text;
      })
      .join('');

    return out;
  });

  return { markdown: processed.join(''), mathTokens };
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({ content, theme, onOpenWikiLink }) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const renderedHtml = useMemo(() => {
    const body = stripFrontmatter(content);
    const { markdown, mathTokens } = preprocessMarkdown(body);

    const markedInstance = new Marked({
      gfm: true,
      breaks: false,
    });

    markedInstance.use({
      renderer: {
        code({ text, lang }) {
          const language = (lang || '').trim().toLowerCase();
          if (language === 'mermaid') {
            return `<div class="mermaid-block"><div class="mermaid">${escapeHtml(text)}</div></div>`;
          }
          const highlighted =
            language && hljs.getLanguage(language)
              ? hljs.highlight(text, { language }).value
              : hljs.highlightAuto(text).value;
          return `<pre><button type="button" class="copy-code-btn">复制</button><code class="hljs language-${escapeHtml(language || 'text')}">${highlighted}</code></pre>`;
        },
        link({ href, text }) {
          if (href && href.startsWith('wikilink://')) {
            const target = decodeURIComponent(href.slice('wikilink://'.length));
            return `<a href="#" class="wikilink" data-wikilink="${escapeHtml(target)}">${text}</a>`;
          }
          return `<a href="${escapeHtml(href || '#')}" target="_blank" rel="noopener noreferrer">${text}</a>`;
        },
      },
    });

    let html = markedInstance.parse(markdown) as string;
    for (const [token, replacement] of mathTokens.entries()) {
      html = html.replaceAll(token, replacement);
    }

    return DOMPurify.sanitize(html, {
      ADD_ATTR: ['data-wikilink', 'target', 'rel'],
    });
  }, [content]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // 渲染 Mermaid 流程图
    const mermaidNodes = Array.from(el.querySelectorAll<HTMLElement>('.mermaid'));
    if (mermaidNodes.length > 0) {
      mermaid.initialize({
        startOnLoad: false,
        theme: theme === 'dark' ? 'dark' : 'default',
        securityLevel: 'strict',
      });
      mermaid.run({ nodes: mermaidNodes }).catch(() => {
        // 语法未输入完整时不崩溃
      });
    }

    // 绑定复制代码与双链跳转事件
    const handleClick = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement;
      const wikiEl = target.closest<HTMLAnchorElement>('a[data-wikilink]');
      if (wikiEl) {
        ev.preventDefault();
        const linkTarget = wikiEl.getAttribute('data-wikilink');
        if (linkTarget && onOpenWikiLink) {
          onOpenWikiLink(linkTarget);
        }
        return;
      }

      const copyBtn = target.closest<HTMLButtonElement>('button.copy-code-btn');
      if (copyBtn) {
        const pre = copyBtn.parentElement;
        const codeText = pre?.querySelector('code')?.textContent ?? '';
        navigator.clipboard?.writeText(codeText).then(() => {
          copyBtn.textContent = '已复制';
          setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1500);
        });
      }
    };

    el.addEventListener('click', handleClick);
    return () => {
      el.removeEventListener('click', handleClick);
    };
  }, [renderedHtml, theme, onOpenWikiLink]);

  return (
    <div
      ref={containerRef}
      className="markdown-body"
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
};
