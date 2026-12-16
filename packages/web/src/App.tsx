import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Bot,
  Cloud,
  Columns2,
  Eye,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  GitPullRequest,
  Inbox,
  Link2,
  Moon,
  PenLine,
  Save,
  Search,
  Send,
  Sun,
  Trash2,
} from 'lucide-react';
import { api, ApiError, getSavedToken, setSavedToken } from './api';
import { AgentModal } from './components/AgentModal';
import { MarkdownView } from './components/MarkdownView';
import { ProposalsPane } from './components/ProposalsPane';
import { SyncModal } from './components/SyncModal';
import type { ChangeProposal, NoteDetail, NoteMeta, SearchHit, TreeNode } from './types';

type ViewMode = 'edit' | 'split' | 'preview';
type MainTab = 'editor' | 'proposals' | 'inbox';
type MobileTab = 'notes' | 'view' | 'inbox' | 'proposals' | 'sync';

function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return isMobile;
}

export const App: React.FC = () => {
  const isMobile = useIsMobile();

  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    localStorage.getItem('markloom_theme') === 'dark' ? 'dark' : 'light'
  );
  const [vaultName, setVaultName] = useState('MarkLoom');
  const [needToken, setNeedToken] = useState(false);
  const [tokenInput, setTokenInput] = useState(getSavedToken());

  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  const [activePath, setActivePath] = useState('');
  const [noteDetail, setNoteDetail] = useState<NoteDetail | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [mainTab, setMainTab] = useState<MainTab>('editor');
  const [mobileTab, setMobileTab] = useState<MobileTab>('view');

  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [inboxText, setInboxText] = useState('');
  const [inboxNotice, setInboxNotice] = useState('');

  const [syncOpen, setSyncOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('markloom_theme', theme);
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        setNeedToken(true);
        return;
      }
      showToast(err instanceof Error ? err.message : String(err));
    },
    [showToast]
  );

  const loadNote = useCallback(
    async (relPath: string) => {
      try {
        const res = await api.readNote(relPath);
        setActivePath(res.note.path);
        setNoteDetail(res.note);
        setDraftContent(res.note.content);
        setDirty(false);
      } catch (err) {
        handleApiError(err);
      }
    },
    [handleApiError]
  );

  const refreshAll = useCallback(
    async (preferredPath?: string) => {
      try {
        const [health, notesRes, propRes] = await Promise.all([
          api.health(),
          api.listNotes({ q: searchQuery || undefined, tag: activeTag || undefined }),
          api.listProposals(),
        ]);
        setVaultName(health.vaultName);
        setNotes(notesRes.notes);
        setTree(notesRes.tree);
        setTags(notesRes.tags);
        setHits(notesRes.hits);
        setProposals(propRes.proposals);
        setNeedToken(false);

        const target =
          preferredPath ||
          (activePath && notesRes.notes.some((n) => n.path === activePath)
            ? activePath
            : notesRes.notes[0]?.path || '');
        if (target) {
          await loadNote(target);
        } else {
          setActivePath('');
          setNoteDetail(null);
          setDraftContent('');
        }
      } catch (err) {
        handleApiError(err);
      }
    },
    [activePath, activeTag, handleApiError, loadNote, searchQuery]
  );

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 搜索与标签变化时刷新列表
  useEffect(() => {
    const timer = setTimeout(() => {
      api
        .listNotes({ q: searchQuery || undefined, tag: activeTag || undefined })
        .then((res) => {
          setNotes(res.notes);
          setTree(res.tree);
          setTags(res.tags);
          setHits(res.hits);
        })
        .catch(handleApiError);
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, activeTag, handleApiError]);

  const handleSave = useCallback(async () => {
    if (!activePath || saving) return;
    setSaving(true);
    try {
      await api.saveNote(activePath, draftContent);
      setDirty(false);
      await loadNote(activePath);
      const listRes = await api.listNotes();
      setNotes(listRes.notes);
      setTree(listRes.tree);
      setTags(listRes.tags);
      showToast('已保存到本地磁盘');
    } catch (err) {
      handleApiError(err);
    } finally {
      setSaving(false);
    }
  }, [activePath, draftContent, handleApiError, loadNote, saving, showToast]);

  // Ctrl+S / Cmd+S 保存快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave]);

  const handleCreateNote = async () => {
    const name = window.prompt('请输入新笔记路径（如 随笔/想法.md）：', '新笔记.md');
    if (!name?.trim()) return;
    const relPath = name.trim().endsWith('.md') ? name.trim() : `${name.trim()}.md`;
    const title = relPath.split('/').pop()?.replace(/\.md$/i, '') || '新笔记';
    const initial = `---\ntitle: ${title}\ntags: [笔记]\n---\n\n# ${title}\n\n`;
    try {
      await api.saveNote(relPath, initial);
      await refreshAll(relPath);
      setMainTab('editor');
      if (isMobile) setMobileTab('view');
      showToast(`已创建 ${relPath}`);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleDeleteNote = async () => {
    if (!activePath) return;
    if (!window.confirm(`确定删除 ${activePath} 吗？此操作将直接删除本地文件。`)) return;
    try {
      await api.deleteNote(activePath);
      showToast(`已删除 ${activePath}`);
      await refreshAll();
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleOpenWikiLink = useCallback(
    (target: string) => {
      const clean = target.replace(/\.md$/i, '').toLowerCase();
      const matched = notes.find((n) => {
        const noExt = n.path.replace(/\.md$/i, '').toLowerCase();
        const base = noExt.split('/').pop() || '';
        return noExt === clean || base === clean;
      });
      if (matched) {
        loadNote(matched.path);
        setMainTab('editor');
        if (isMobile) setMobileTab('view');
      } else {
        showToast(`未找到双链目标笔记：${target}`);
      }
    },
    [isMobile, loadNote, notes, showToast]
  );

  const handleApproveProposal = async (id: string, force = false) => {
    try {
      await api.approveProposal(id, force);
      showToast('已批准并合并到本地文件');
      await refreshAll(activePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!force && msg.includes('外部修改')) {
        if (window.confirm(`${msg}\n\n是否强制覆盖合并？`)) {
          return handleApproveProposal(id, true);
        }
      }
      handleApiError(err);
    }
  };

  const handleRejectProposal = async (id: string) => {
    try {
      await api.rejectProposal(id);
      showToast('已拒绝该变更提案');
      const propRes = await api.listProposals();
      setProposals(propRes.proposals);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleCreateDemoProposal = async () => {
    const target = activePath || 'Inbox.md';
    const current =
      target === activePath && draftContent
        ? draftContent
        : notes.find((n) => n.path === target)
          ? (await api.readNote(target)).note.content
          : '# Inbox';
    const addition = `${current.trimEnd()}\n\n## Agent 梳理建议\n\n- 已自动补充结构化摘要与待办追踪。\n- 可在审阅台直接确认合并，或点击拒绝保留原文。\n`;
    await api.createProposal({
      targetPath: target,
      operation: 'update',
      content: addition,
      author: 'note-polisher-demo',
      reason: '演示 Agent PR 式变更提案：在文末追加整理建议章节',
    });
    const propRes = await api.listProposals();
    setProposals(propRes.proposals);
    showToast('已生成演示变更提案');
  };

  const handleSubmitInbox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inboxText.trim()) return;
    try {
      await api.appendInbox(inboxText.trim(), isMobile ? 'mobile' : 'web');
      setInboxText('');
      setInboxNotice('已快速写入 Inbox.md');
      setTimeout(() => setInboxNotice(''), 2200);
      await refreshAll(activePath === 'Inbox.md' ? 'Inbox.md' : undefined);
    } catch (err) {
      handleApiError(err);
    }
  };

  const insertMarkdownSnippet = (snippet: string) => {
    const ta = textareaRef.current;
    if (!ta) {
      setDraftContent((prev) => `${prev}${snippet}`);
      setDirty(true);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const next = `${draftContent.slice(0, start)}${snippet}${draftContent.slice(end)}`;
    setDraftContent(next);
    setDirty(true);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  };

  const pendingCount = useMemo(
    () => proposals.filter((p) => p.status === 'pending').length,
    [proposals]
  );

  const renderTreeNodes = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.type === 'dir') {
        const isExpanded = expandedDirs[node.path] ?? true;
        return (
          <div key={node.path}>
            <div
              className="tree-row"
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() =>
                setExpandedDirs((prev) => ({ ...prev, [node.path]: !isExpanded }))
              }
            >
              {isExpanded ? <FolderOpen size={15} /> : <Folder size={15} />}
              <span>{node.name}</span>
            </div>
            {isExpanded && node.children && renderTreeNodes(node.children, depth + 1)}
          </div>
        );
      }
      return (
        <div
          key={node.path}
          className={`tree-row ${activePath === node.path ? 'active' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => {
            loadNote(node.path);
            setMainTab('editor');
            if (isMobile) setMobileTab('view');
          }}
        >
          <FileText size={14} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {node.title || node.name}
          </span>
        </div>
      );
    });

  const sidebarEl = (
    <aside className="sidebar">
      <div className="sidebar-section">
        <div className="search-box">
          <Search size={14} color="var(--text-soft)" />
          <input
            placeholder="搜索笔记标题或正文..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        {tags.length > 0 && (
          <div className="tag-strip">
            <button
              type="button"
              className={`tag-chip ${activeTag === '' ? 'active' : ''}`}
              onClick={() => setActiveTag('')}
            >
              全部
            </button>
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`tag-chip ${activeTag === tag ? 'active' : ''}`}
                onClick={() => setActiveTag((prev) => (prev === tag ? '' : tag))}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="tree-scroll">
        {hits ? (
          hits.length === 0 ? (
            <div style={{ padding: 14, fontSize: 13, color: 'var(--text-soft)' }}>没有匹配的笔记</div>
          ) : (
            hits.map((h) => (
              <div
                key={h.path}
                className={`tree-row ${activePath === h.path ? 'active' : ''}`}
                style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}
                onClick={() => {
                  loadNote(h.path);
                  setMainTab('editor');
                  if (isMobile) setMobileTab('view');
                }}
              >
                <div style={{ fontWeight: 600 }}>{h.title}</div>
                {h.matches[0] && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>
                    L{h.matches[0].line}: {h.matches[0].text}
                  </div>
                )}
              </div>
            ))
          )
        ) : (
          renderTreeNodes(tree)
        )}
      </div>
    </aside>
  );

  const effectiveMode: ViewMode = isMobile && viewMode === 'split' ? 'preview' : viewMode;

  const editorWorkspaceEl = (
    <div className="main-pane">
      <div className="editor-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <strong
            style={{
              fontSize: 13.5,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activePath || '未选择笔记'}
          </strong>
          {dirty && (
            <span className="brand-badge" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>
              未保存
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="mode-tabs">
            <button
              type="button"
              className={`mode-tab ${effectiveMode === 'preview' ? 'active' : ''}`}
              onClick={() => setViewMode('preview')}
            >
              <Eye size={13} />
              展示
            </button>
            {!isMobile && (
              <button
                type="button"
                className={`mode-tab ${effectiveMode === 'split' ? 'active' : ''}`}
                onClick={() => setViewMode('split')}
              >
                <Columns2 size={13} />
                分屏
              </button>
            )}
            <button
              type="button"
              className={`mode-tab ${effectiveMode === 'edit' ? 'active' : ''}`}
              onClick={() => setViewMode('edit')}
            >
              <PenLine size={13} />
              编辑
            </button>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={!activePath || !dirty || saving}
          >
            <Save size={14} />
            {saving ? '保存中...' : '保存'}
          </button>

          <button
            type="button"
            className="btn btn-danger btn-icon"
            title="删除笔记"
            onClick={handleDeleteNote}
            disabled={!activePath}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="split-container">
        {(effectiveMode === 'edit' || effectiveMode === 'split') && (
          <div className="editor-col" style={{ borderRight: effectiveMode === 'split' ? undefined : 'none' }}>
            <div className="md-format-bar">
              <button type="button" onClick={() => insertMarkdownSnippet('## ')}>H2</button>
              <button type="button" onClick={() => insertMarkdownSnippet('**粗体**')}>B</button>
              <button type="button" onClick={() => insertMarkdownSnippet('\n- [ ] ')}>待办</button>
              <button type="button" onClick={() => insertMarkdownSnippet('\n> ')}>引用</button>
              <button type="button" onClick={() => insertMarkdownSnippet('\n```ts\n\n```\n')}>代码块</button>
              <button type="button" onClick={() => insertMarkdownSnippet('[[笔记名称]]')}>双链</button>
              <button
                type="button"
                onClick={() =>
                  insertMarkdownSnippet('\n| 列1 | 列2 |\n| :--- | :--- |\n| 内容 | 内容 |\n')
                }
              >
                表格
              </button>
            </div>
            <textarea
              ref={textareaRef}
              className="editor-textarea"
              value={draftContent}
              placeholder="在此撰写 Markdown..."
              onChange={(e) => {
                setDraftContent(e.target.value);
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  insertMarkdownSnippet('  ');
                }
              }}
            />
          </div>
        )}

        {(effectiveMode === 'preview' || effectiveMode === 'split') && (
          <div className="preview-col">
            <div className="preview-scroll">
              <MarkdownView
                content={draftContent}
                theme={theme}
                onOpenWikiLink={handleOpenWikiLink}
              />
            </div>
          </div>
        )}

        {!isMobile && noteDetail && (
          <aside className="inspector">
            <p className="inspector-title">文章大纲（TOC）</p>
            {noteDetail.headings.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-soft)', marginBottom: 16 }}>暂无标题</div>
            ) : (
              <div style={{ marginBottom: 18 }}>
                {noteDetail.headings.map((h, i) => (
                  <div
                    key={i}
                    className="toc-item"
                    style={{ paddingLeft: 6 + (h.level - 1) * 10 }}
                    title={h.text}
                  >
                    {h.text}
                  </div>
                ))}
              </div>
            )}

            <p className="inspector-title">双向链接</p>
            <div style={{ fontSize: 12, color: 'var(--text-soft)', marginBottom: 6 }}>
              出链 ({noteDetail.links.length})
            </div>
            {noteDetail.links.map((l) => (
              <div key={l} className="toc-item" onClick={() => handleOpenWikiLink(l)}>
                <Link2 size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                {l}
              </div>
            ))}

            <div style={{ fontSize: 12, color: 'var(--text-soft)', margin: '10px 0 6px' }}>
              反向链接 ({noteDetail.backlinks.length})
            </div>
            {noteDetail.backlinks.map((b) => (
              <div key={b} className="toc-item" onClick={() => loadNote(b)}>
                <Link2 size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                {b}
              </div>
            ))}
          </aside>
        )}
      </div>
    </div>
  );

  const inboxPaneEl = (
    <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
      <div className="inbox-card">
        <h2 style={{ margin: '0 0 6px', fontSize: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Inbox size={19} />
          灵感速记收件箱（Inbox.md）
        </h2>
        <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-soft)' }}>
          手机端或桌面端随时记下一句灵感，自动追加时间戳到 <code>Inbox.md</code>，稍后可由 Agent 一键归档整理。
        </p>
        <form onSubmit={handleSubmitInbox}>
          <textarea
            className="form-input"
            rows={4}
            placeholder="记下你的想法、摘录或待办事项..."
            value={inboxText}
            onChange={(e) => setInboxText(e.target.value)}
            style={{ resize: 'vertical', marginBottom: 10 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12.5, color: 'var(--success)' }}>{inboxNotice}</span>
            <button type="submit" className="btn btn-primary" disabled={!inboxText.trim()}>
              <Send size={14} />
              写入 Inbox.md
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <BookOpen size={18} color="var(--accent)" />
          <span>MarkLoom</span>
          <span className="brand-badge">{vaultName}</span>
        </div>

        <div className="topbar-actions">
          <button type="button" className="btn" onClick={handleCreateNote}>
            <FilePlus size={14} />
            <span className="desktop-only">新建笔记</span>
          </button>

          <button
            type="button"
            className={`btn desktop-only ${mainTab === 'proposals' ? 'btn-primary' : ''}`}
            onClick={() => setMainTab((t) => (t === 'proposals' ? 'editor' : 'proposals'))}
          >
            <GitPullRequest size={14} />
            Agent 审批
            {pendingCount > 0 && <span className="pill-count">{pendingCount}</span>}
          </button>

          <button
            type="button"
            className={`btn desktop-only ${mainTab === 'inbox' ? 'btn-primary' : ''}`}
            onClick={() => setMainTab((t) => (t === 'inbox' ? 'editor' : 'inbox'))}
          >
            <Inbox size={14} />
            速记
          </button>

          <button type="button" className="btn desktop-only" onClick={() => setSyncOpen(true)}>
            <Cloud size={14} />
            云同步
          </button>

          <button type="button" className="btn" onClick={() => setAgentOpen(true)}>
            <Bot size={14} />
            <span className="desktop-only">MCP 接入</span>
          </button>

          <button
            type="button"
            className="btn btn-icon"
            title="切换深浅色主题"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          >
            {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
          </button>
        </div>
      </header>

      <div className="workspace">
        {!isMobile ? (
          <>
            {sidebarEl}
            {mainTab === 'proposals' ? (
              <ProposalsPane
                proposals={proposals}
                currentNotePath={activePath}
                onApprove={handleApproveProposal}
                onReject={handleRejectProposal}
                onCreateDemoProposal={handleCreateDemoProposal}
              />
            ) : mainTab === 'inbox' ? (
              inboxPaneEl
            ) : (
              editorWorkspaceEl
            )}
          </>
        ) : (
          <>
            {mobileTab === 'notes' && sidebarEl}
            {mobileTab === 'view' && editorWorkspaceEl}
            {mobileTab === 'inbox' && inboxPaneEl}
            {mobileTab === 'proposals' && (
              <ProposalsPane
                proposals={proposals}
                currentNotePath={activePath}
                onApprove={handleApproveProposal}
                onReject={handleRejectProposal}
                onCreateDemoProposal={handleCreateDemoProposal}
              />
            )}
          </>
        )}
      </div>

      {isMobile && (
        <nav className="mobile-nav">
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'notes' ? 'active' : ''}`}
            onClick={() => setMobileTab('notes')}
          >
            <Folder size={18} />
            笔记
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'view' ? 'active' : ''}`}
            onClick={() => setMobileTab('view')}
          >
            <BookOpen size={18} />
            展示
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'inbox' ? 'active' : ''}`}
            onClick={() => setMobileTab('inbox')}
          >
            <Inbox size={18} />
            速记
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'proposals' ? 'active' : ''}`}
            onClick={() => setMobileTab('proposals')}
          >
            <GitPullRequest size={18} />
            审批 {pendingCount > 0 ? `(${pendingCount})` : ''}
          </button>
          <button
            type="button"
            className="mobile-nav-btn"
            onClick={() => setSyncOpen(true)}
          >
            <Cloud size={18} />
            同步
          </button>
        </nav>
      )}

      <SyncModal
        open={syncOpen}
        onClose={() => setSyncOpen(false)}
        onSyncCompleted={() => refreshAll(activePath)}
      />

      <AgentModal open={agentOpen} onClose={() => setAgentOpen(false)} />

      {needToken && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: 420 }}>
            <h3 style={{ marginTop: 0 }}>需要访问令牌（Token）</h3>
            <p style={{ fontSize: 13, color: 'var(--text-soft)' }}>
              当前 MarkLoom 服务已开启访问保护，请输入启动参数中的 <code>--token</code> 密钥：
            </p>
            <input
              className="form-input"
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="输入访问令牌"
              style={{ marginBottom: 12 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setSavedToken(tokenInput);
                  refreshAll();
                }}
              >
                验证并进入
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          style={{
            position: 'fixed',
            bottom: isMobile ? 72 : 20,
            right: 20,
            background: '#0f172a',
            color: '#fff',
            padding: '9px 14px',
            borderRadius: 10,
            fontSize: 13,
            boxShadow: 'var(--shadow)',
            zIndex: 80,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
};
