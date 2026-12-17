import React, { useEffect, useMemo, useRef } from 'react';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js';
import 'highlight.js/styles/github-dark.css';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { Marked } from 'marked';
import { buildAssetUrl } from '../api';

interface MarkdownViewProps {
  content: string;
  theme: 'light' | 'dark';
  workspaceId?: string;
  hideLeadingTitle?: string;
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
        mathTokens.set(key, `<div class="katex-card">${html}</div>`);
      } catch {
        mathTokens.set(key, `<pre>${escapeHtml(expr)}</pre>`);
      }
      return `\n\n${key}\n\n`;
    });

    // 行内公式 $...$ 与 [[双链]]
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

export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  theme,
  workspaceId,
  hideLeadingTitle,
  onOpenWikiLink,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const { renderedHtml, mermaidSources } = useMemo(() => {
    const body = stripFrontmatter(content);
    const { markdown, mathTokens } = preprocessMarkdown(body);
    const mermaidSources = new Map<string, string>();
    let mermaidSeq = 0;

    const markedInstance = new Marked({
      gfm: true,
      breaks: false,
    });

    let headingIndex = 0;
    const normalizedHidden = hideLeadingTitle?.trim().toLowerCase();

    markedInstance.use({
      renderer: {
        heading({ tokens, depth }) {
          const innerHtml = this.parser.parseInline(tokens);
          const plainText = innerHtml.replace(/<[^>]+>/g, '').trim().toLowerCase();
          const currentIdx = headingIndex++;
          if (currentIdx === 0 && depth === 1 && normalizedHidden && plainText === normalizedHidden) {
            return `<span class="sr-heading-anchor" data-heading-idx="0"></span>`;
          }
          return `<h${depth} data-heading-idx="${currentIdx}">${innerHtml}</h${depth}>\n`;
        },
        table(token) {
          const headerCells = token.header
            .map((cell) => {
              const alignAttr = cell.align ? ` style="text-align:${cell.align}"` : '';
              return `<th${alignAttr}>${this.parser.parseInline(cell.tokens)}</th>`;
            })
            .join('');
          const bodyRows = token.rows
            .map((row) => {
              const cells = row
                .map((cell) => {
                  const alignAttr = cell.align ? ` style="text-align:${cell.align}"` : '';
                  return `<td${alignAttr}>${this.parser.parseInline(cell.tokens)}</td>`;
                })
                .join('');
              return `<tr>${cells}</tr>`;
            })
            .join('');
          return `<div class="md-table-wrap"><table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>\n`;
        },
        code({ text, lang }) {
          const language = (lang || '').trim().toLowerCase();
          if (language === 'mermaid') {
            const id = `ml_mmd_slot_${mermaidSeq++}`;
            mermaidSources.set(id, text);
            return `<div class="mermaid-block"><div class="mermaid-src" id="${id}"></div></div>\n`;
          }
          const highlighted =
            language && hljs.getLanguage(language)
              ? hljs.highlight(text, { language }).value
              : hljs.highlightAuto(text).value;
          const label = escapeHtml(language || 'text');
          return `<div class="code-card"><div class="code-card-head"><span>${label}</span><button type="button" class="copy-code-btn">复制</button></div><pre><code class="hljs language-${label}">${highlighted}</code></pre></div>\n`;
        },
        link({ href, text }) {
          if (href && href.startsWith('wikilink://')) {
            const target = decodeURIComponent(href.slice('wikilink://'.length));
            return `<button type="button" class="wikilink" data-wikilink="${escapeHtml(target)}">${text}</button>`;
          }
          return `<a href="${escapeHtml(href || '#')}" target="_blank" rel="noopener noreferrer">${text}</a>`;
        },
        image({ href, title, text }) {
          const rawHref = (href || '').trim();
          const normalized = rawHref.replace(/^\.\//, '');
          const finalSrc =
            normalized.startsWith('assets/') && !/^[a-zA-Z]+:/.test(normalized)
              ? buildAssetUrl(normalized, workspaceId)
              : rawHref;
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
          return `<figure class="md-image-figure"><img src="${escapeHtml(finalSrc)}" alt="${escapeHtml(text || '')}"${titleAttr} loading="lazy" /></figure>\n`;
        },
      },
    });

    let html = markedInstance.parse(markdown) as string;
    for (const [token, replacement] of mathTokens.entries()) {
      html = html.replaceAll(token, replacement);
    }

    const sanitized = DOMPurify.sanitize(html, {
      ADD_TAGS: ['button', 'figure', 'img'],
      ADD_ATTR: ['data-wikilink', 'data-heading-idx', 'target', 'rel', 'type', 'src', 'alt', 'title', 'loading'],
    });
    return { renderedHtml: sanitized, mermaidSources };
  }, [content, hideLeadingTitle, workspaceId]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let cancelled = false;
    if (mermaidSources.size > 0) {
      import('mermaid')
        .then(async ({ default: mermaid }) => {
          if (cancelled) return;
          mermaid.initialize({
            startOnLoad: false,
            theme: theme === 'dark' ? 'dark' : 'neutral',
            securityLevel: 'strict',
          });

          let idx = 0;
          for (const [slotId, src] of mermaidSources.entries()) {
            const node = el.querySelector<HTMLElement>(`#${slotId}`);
            if (!node || cancelled) continue;
            try {
              const uid = `ml_mmd_${Date.now()}_${idx++}_${Math.random().toString(36).slice(2, 7)}`;
              const { svg } = await mermaid.render(uid, src);
              if (!cancelled) {
                node.innerHTML = `<div class="mermaid">${svg}</div>`;
              }
            } catch {
              if (!cancelled) {
                node.textContent = src;
              }
            }
          }
        })
        .catch(() => {});
    }

    const handleClick = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement;
      const wikiEl = target.closest<HTMLButtonElement>('button[data-wikilink]');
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
        const card = copyBtn.closest('.code-card');
        const codeText = card?.querySelector('pre code')?.textContent ?? '';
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
      cancelled = true;
      el.removeEventListener('click', handleClick);
    };
  }, [renderedHtml, mermaidSources, theme, onOpenWikiLink]);

  return (
    <div
      ref={containerRef}
      className="markdown-body"
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
};
