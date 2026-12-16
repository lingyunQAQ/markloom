import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  Cloud,
  Columns2,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  GitPullRequest,
  Inbox,
  Link2,
  ListTree,
  Moon,
  PanelRight,
  PenLine,
  Plus,
  Save,
  Search,
  Send,
  Sparkles,
  Sun,
  Trash2,
} from 'lucide-react';
import { api, ApiError, getSavedToken, setSavedToken } from './api';
import { AgentModal } from './components/AgentModal';
import { CreateNoteModal } from './components/CreateNoteModal';
import { MarkdownView } from './components/MarkdownView';
import { ProposalsPane } from './components/ProposalsPane';
import { SyncModal } from './components/SyncModal';
import type {
  ChangeProposal,
  MaskedSyncConfig,
  NoteDetail,
  NoteMeta,
  SearchHit,
  TreeNode,
} from './types';

type ViewMode = 'preview' | 'split' | 'edit';
type MainTab = 'editor' | 'proposals' | 'inbox';
type MobileTab = 'notes' | 'view' | 'inbox' | 'proposals';

function useViewportSize(): { width: number; isMobile: boolean } {
  const [width, setWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return { width, isMobile: width < 768 };
}

function describeSyncProvider(cfg: MaskedSyncConfig | null): {
  label: string;
  shortStatus: string;
  online: boolean;
} {
  if (!cfg || cfg.provider === 'none') {
    return { label: '云同步 · 未启用', shortStatus: '仅本地存储', online: false };
  }
  if (cfg.provider === 'jianguoyun') {
    const ready = Boolean(cfg.jianguoyun.username && cfg.jianguoyun.hasPassword);
    return {
      label: '云同步 · 坚果云',
      shortStatus: ready ? '坚果云已配置' : '坚果云待完善',
      online: ready,
    };
  }
  if (cfg.provider === 'aliyunpan') {
    const ready = cfg.aliyunpan.hasAccessToken;
    return {
      label: '云同步 · 阿里云盘',
      shortStatus: ready ? '阿里云盘已授权' : '阿里云盘待扫码',
      online: ready,
    };
  }
  const ready = Boolean(cfg.webdav.endpoint);
  return {
    label: '云同步 · WebDAV',
    shortStatus: ready ? 'WebDAV 已配置' : 'WebDAV 待配置',
    online: ready,
  };
}

export const App: React.FC = () => {
  const { width: viewportWidth, isMobile } = useViewportSize();

  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    localStorage.getItem('markloom_theme') === 'dark' ? 'dark' : 'light'
  );
  const [vaultName, setVaultName] = useState('demo-vault');
  const [needToken, setNeedToken] = useState(false);
  const [tokenInput, setTokenInput] = useState(getSavedToken());

  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  const [activePath, setActivePath] = useState('');
  const [noteDetail, setNoteDetail] = useState<NoteDetail | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>('preview');
  const [mainTab, setMainTab] = useState<MainTab>('editor');
  const [mobileTab, setMobileTab] = useState<MobileTab>('view');
  const [inspectorOverride, setInspectorOverride] = useState<boolean | null>(null);
  const [activeTocIdx, setActiveTocIdx] = useState(0);

  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [dismissedBannerIds, setDismissedBannerIds] = useState<Record<string, boolean>>({});
  const [syncConfig, setSyncConfig] = useState<MaskedSyncConfig | null>(null);

  const [inboxText, setInboxText] = useState('');
  const [inboxContent, setInboxContent] = useState('');
  const [inboxNotice, setInboxNotice] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('markloom_theme', theme);
  }, [theme]);

  // 切换分屏/展示模式时清除手动大纲覆盖，避免小屏分屏挤压
  useEffect(() => {
    setInspectorOverride(null);
  }, [viewMode]);

  useEffect(() => {
    setConfirmDelete(false);
  }, [activePath]);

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
        setActiveTocIdx(0);
        if (previewScrollRef.current) {
          previewScrollRef.current.scrollTop = 0;
        }
      } catch (err) {
        handleApiError(err);
      }
    },
    [handleApiError]
  );

  const refreshAll = useCallback(
    async (preferredPath?: string) => {
      try {
        const [health, notesRes, propRes, syncRes] = await Promise.all([
          api.health(),
          api.listNotes({ q: searchQuery || undefined, tag: activeTag || undefined }),
          api.listProposals(),
          api.getSyncConfig().catch(() => null),
        ]);
        setVaultName(health.vaultName);
        setNotes(notesRes.notes);
        setTree(notesRes.tree);
        setTags(notesRes.tags);
        setHits(notesRes.hits);
        setProposals(propRes.proposals);
        if (syncRes) setSyncConfig(syncRes.config);
        setNeedToken(false);

        const target =
          preferredPath ||
          (activePath && notesRes.notes.some((n) => n.path === activePath)
            ? activePath
            : notesRes.notes.find((n) => n.path.includes('欢迎'))?.path ||
              notesRes.notes[0]?.path ||
              '');
        if (target) {
          await loadNote(target);
        } else {
          setActivePath('');
          setNoteDetail(null);
          setDraftContent('');
        }

        // 顺便拉取 Inbox.md 预览供速记视图实时查看
        api
          .readNote('Inbox.md')
          .then((r) => setInboxContent(r.note.content))
          .catch(() => setInboxContent(''));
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
    }, 160);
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

  // 全局快捷键：Ctrl+S 保存，Ctrl+K 聚焦搜索，Esc 关闭弹窗
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setCreateOpen(false);
        setSyncOpen(false);
        setAgentOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave]);

  const handleCreateNote = async (relPath: string, initialContent: string) => {
    try {
      await api.saveNote(relPath, initialContent);
      await refreshAll(relPath);
      setMainTab('editor');
      setViewMode(isMobile ? 'edit' : 'split');
      if (isMobile) setMobileTab('view');
      showToast(`已创建 ${relPath}`);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleDeleteNote = async () => {
    if (!activePath) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3200);
      return;
    }
    try {
      await api.deleteNote(activePath);
      setConfirmDelete(false);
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

  const handleScrollToHeading = (idx: number) => {
    setActiveTocIdx(idx);
    const root = previewScrollRef.current;
    if (!root) return;
    const targetEl = root.querySelector<HTMLElement>(`[data-heading-idx="${idx}"]`);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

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
    const target = activePath || '欢迎使用 MarkLoom.md';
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
      author: 'note-polisher',
      reason: '补充结构化摘要与待办追踪章节',
    });
    const propRes = await api.listProposals();
    setProposals(propRes.proposals);
    showToast('已生成待审阅变更提案');
  };

  const handleSubmitInbox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inboxText.trim()) return;
    try {
      await api.appendInbox(inboxText.trim(), isMobile ? 'mobile' : 'web');
      setInboxText('');
      setInboxNotice('已快速写入 Inbox.md');
      setTimeout(() => setInboxNotice(''), 2400);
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

  const pendingProposals = useMemo(
    () => proposals.filter((p) => p.status === 'pending'),
    [proposals]
  );

  // 当前文档上方内嵌的 PR 提案横幅：优先显示当前打开文档的待审提案
  const activeBannerProposal = useMemo(() => {
    const candidates = pendingProposals.filter((p) => !dismissedBannerIds[p.id]);
    return (
      candidates.find((p) => p.targetPath === activePath) ||
      candidates[0] ||
      null
    );
  }, [activePath, dismissedBannerIds, pendingProposals]);

  const syncMeta = useMemo(() => describeSyncProvider(syncConfig), [syncConfig]);
  const effectiveMode: ViewMode = isMobile && viewMode === 'split' ? 'preview' : viewMode;

  // 右侧悬浮卡片自动显示策略：窄桌面分屏（<1480px）默认收起以防表格折行，支持手动开关
  const autoShowInspector =
    !isMobile &&
    viewportWidth >= 1024 &&
    mainTab === 'editor' &&
    noteDetail !== null &&
    (effectiveMode !== 'split' || viewportWidth >= 1480);
  const showInspector =
    !isMobile &&
    mainTab === 'editor' &&
    noteDetail !== null &&
    (inspectorOverride !== null ? inspectorOverride : autoShowInspector);

  const inboxCount = useMemo(() => {
    return (inboxContent.match(/^- \[/gm) ?? []).length;
  }, [inboxContent]);

  const renderTreeNodes = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.type === 'dir') {
        const isExpanded = expandedDirs[node.path] ?? true;
        return (
          <div key={node.path}>
            <div
              className="tree-row"
              style={{ paddingLeft: 10 + depth * 14 }}
              onClick={() =>
                setExpandedDirs((prev) => ({ ...prev, [node.path]: !isExpanded }))
              }
            >
              {isExpanded ? <FolderOpen size={15} /> : <Folder size={15} />}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {node.name}
              </span>
            </div>
            {isExpanded && node.children && renderTreeNodes(node.children, depth + 1)}
          </div>
        );
      }
      return (
        <div
          key={node.path}
          className={`tree-row ${activePath === node.path ? 'active' : ''}`}
          style={{ paddingLeft: 10 + depth * 14 }}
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
      {!isMobile && (
        <div className="brand-header">
          <div className="brand-logo">
            <BookOpen size={16} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-title">MarkLoom</div>
            <div className="brand-sub">{vaultName} · {syncMeta.shortStatus}</div>
          </div>
        </div>
      )}

      <button type="button" className="cta-new-note" onClick={() => setCreateOpen(true)}>
        <Plus size={16} />
        <span>新建笔记</span>
      </button>

      {!isMobile && (
        <nav className="nav-quick-list" aria-label="工作区导航">
          <button
            type="button"
            className={`nav-item ${mainTab === 'inbox' ? 'active' : ''}`}
            onClick={() => setMainTab((t) => (t === 'inbox' ? 'editor' : 'inbox'))}
          >
            <span className="nav-item-left">
              <Inbox size={16} />
              <span className="nav-item-label">收件箱 Inbox</span>
            </span>
            {inboxCount > 0 && (
              <span style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{inboxCount}</span>
            )}
          </button>

          <button
            type="button"
            className={`nav-item ${mainTab === 'proposals' ? 'active' : ''}`}
            onClick={() => setMainTab((t) => (t === 'proposals' ? 'editor' : 'proposals'))}
          >
            <span className="nav-item-left">
              <GitPullRequest size={16} />
              <span className="nav-item-label">Agent 审批台</span>
            </span>
            {pendingProposals.length > 0 && (
              <span className="pill-badge pill-badge-warn">
                <span className="status-dot warn" />
                {pendingProposals.length} 待审
              </span>
            )}
          </button>

          <button type="button" className="nav-item" onClick={() => setSyncOpen(true)}>
            <span className="nav-item-left">
              <Cloud size={16} />
              <span className="nav-item-label">{syncMeta.label}</span>
            </span>
            <span className={`status-dot ${syncMeta.online ? 'online' : 'offline'}`} />
          </button>

          <button type="button" className="nav-item" onClick={() => setAgentOpen(true)}>
            <span className="nav-item-left">
              <Bot size={16} />
              <span className="nav-item-label">MCP 接入</span>
            </span>
          </button>
        </nav>
      )}

      <div className="search-box">
        <Search size={14} color="var(--text-soft)" />
        <input
          ref={searchInputRef}
          placeholder="搜索笔记..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {!isMobile && <kbd className="kbd-chip">⌘K</kbd>}
      </div>

      <div className="tag-filter-head">
        <span className="section-caption">知识库目录 ({notes.length})</span>
        {tags.length > 0 && (
          <button
            type="button"
            className="tag-collapse-btn"
            onClick={() => setTagsExpanded((v) => !v)}
          >
            <span>{activeTag ? `#${activeTag}` : `标签 (${tags.length})`}</span>
            {tagsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        )}
      </div>

      {(tagsExpanded || activeTag !== '') && tags.length > 0 && (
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

      <div className="tree-scroll">
        {hits ? (
          hits.length === 0 ? (
            <div style={{ padding: 14, fontSize: 12.5, color: 'var(--text-soft)' }}>
              没有匹配的笔记
            </div>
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
                  <div
                    style={{
                      fontSize: 11.5,
                      opacity: activePath === h.path ? 0.85 : 0.7,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      width: '100%',
                    }}
                  >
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

      {!isMobile && (
        <div className="sidebar-footer">
          <button
            type="button"
            className="tag-collapse-btn"
            style={{ fontSize: 12.5, padding: '4px 6px' }}
            title="切换深浅色主题"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          >
            {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            <span>{theme === 'light' ? '深色模式' : '浅色模式'}</span>
          </button>
          <span style={{ fontSize: 11, color: 'var(--text-soft)', fontFamily: 'var(--font-mono)' }}>
            v0.1.0
          </span>
        </div>
      )}
    </aside>
  );

  const editorCardEl = (
    <main className="main-card">
      <header className="doc-header">
        <div className={`doc-header-inner ${effectiveMode === 'preview' ? 'align-reading' : ''}`}>
          <div className="doc-header-top">
            <div className="doc-title-block">
              <div className="doc-breadcrumb">
                <span>{activePath || '未选择笔记'}</span>
                {noteDetail && <span>· {noteDetail.wordCount} 字</span>}
                {dirty && <span className="pill-badge pill-badge-warn">未保存</span>}
              </div>
              <h1 className="doc-title">{noteDetail?.title || 'MarkLoom 工作台'}</h1>
              {noteDetail && noteDetail.tags.length > 0 && (
                <div className="doc-meta-row">
                  {noteDetail.tags.map((t) => (
                    <span key={t} className="doc-tag-pill">
                      #{t}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="doc-actions">
              <div className="mode-tabs" role="group" aria-label="视图切换">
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

              {!isMobile && noteDetail && (
                <button
                  type="button"
                  className={`btn btn-sm ${showInspector ? 'active' : ''}`}
                  title="显示或收起右侧大纲与双链卡片"
                  onClick={() => setInspectorOverride(!showInspector)}
                >
                  <PanelRight size={14} />
                  大纲
                </button>
              )}

              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleSave}
                disabled={!activePath || !dirty || saving}
              >
                <Save size={13} />
                {saving ? '保存中...' : '保存'}
              </button>

              <button
                type="button"
                className={`btn btn-sm btn-danger ${confirmDelete ? '' : 'btn-icon'}`}
                title={confirmDelete ? '再次点击确认永久删除' : '删除笔记'}
                onClick={handleDeleteNote}
                disabled={!activePath}
              >
                <Trash2 size={14} />
                {confirmDelete && <span>确认删除?</span>}
              </button>
            </div>
          </div>

          {activeBannerProposal && (
            <div className="agent-pr-banner">
              <div className="agent-pr-banner-left">
                <span className="status-dot warn" />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong>{activeBannerProposal.author}</strong> 对{' '}
                  <code>{activeBannerProposal.targetPath}</code> 提交了变更提案（
                  <span style={{ color: 'var(--success-text)', fontWeight: 600 }}>
                    +{activeBannerProposal.diff.addedCount}
                  </span>{' '}
                  /{' '}
                  <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                    -{activeBannerProposal.diff.removedCount}
                  </span>
                  ）· {activeBannerProposal.reason}
                </span>
              </div>
              <div className="agent-pr-banner-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setMainTab('proposals');
                    if (isMobile) setMobileTab('proposals');
                  }}
                >
                  预览 Diff
                </button>
                <span style={{ color: 'var(--border-strong)' }}>/</span>
                <button
                  type="button"
                  className="link-btn"
                  style={{ color: 'var(--success-text)' }}
                  onClick={() => handleApproveProposal(activeBannerProposal.id, false)}
                >
                  直接批准
                </button>
                <span style={{ color: 'var(--border-strong)' }}>/</span>
                <button
                  type="button"
                  className="link-btn link-btn-muted"
                  onClick={() =>
                    setDismissedBannerIds((prev) => ({ ...prev, [activeBannerProposal.id]: true }))
                  }
                >
                  忽略
                </button>
              </div>
            </div>
          )}
        </div>
      </header>

      <div className={`split-container mode-${effectiveMode}`}>
        {(effectiveMode === 'edit' || effectiveMode === 'split') && (
          <div
            className="editor-col"
            style={{ borderRight: effectiveMode === 'split' ? undefined : 'none' }}
          >
            <div className="md-format-bar">
              <button type="button" onClick={() => insertMarkdownSnippet('## ')}>H2</button>
              <button type="button" onClick={() => insertMarkdownSnippet('**粗体**')}>B</button>
              <button type="button" onClick={() => insertMarkdownSnippet('\n- [ ] ')}>待办</button>
              <button type="button" onClick={() => insertMarkdownSnippet('\n> ')}>引用</button>
              <button type="button" onClick={() => insertMarkdownSnippet('\n```ts\n\n```\n')}>
                代码块
              </button>
              <button type="button" onClick={() => insertMarkdownSnippet('[[笔记名称]]')}>
                双链
              </button>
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
            <div className="preview-scroll" ref={previewScrollRef}>
              <MarkdownView
                content={draftContent}
                theme={theme}
                hideLeadingTitle={noteDetail?.title}
                onOpenWikiLink={handleOpenWikiLink}
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );

  const inspectorRailEl = showInspector && noteDetail && (
    <aside className="inspector-rail">
      <div className="floating-card">
        <div className="floating-card-head">
          <span>文章大纲 (TOC)</span>
          <ListTree size={15} color="var(--text-soft)" />
        </div>
        {noteDetail.headings.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-soft)' }}>暂无标题</div>
        ) : (
          <nav className="toc-list" aria-label="文章大纲">
            {noteDetail.headings.map((h, i) => (
              <button
                key={`${h.line}-${i}`}
                type="button"
                className={`toc-item ${activeTocIdx === i ? 'active' : ''}`}
                style={{ paddingLeft: 6 + (h.level - 1) * 10 }}
                title={h.text}
                onClick={() => handleScrollToHeading(i)}
              >
                {h.text}
              </button>
            ))}
          </nav>
        )}
      </div>

      <div className="floating-card">
        <div className="floating-card-head">
          <span>知识连接</span>
          <Link2 size={15} color="var(--text-soft)" />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="section-caption">出链 ({noteDetail.links.length})</span>
          {noteDetail.links.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--text-soft)' }}>无出链</span>
          ) : (
            noteDetail.links.map((l) => (
              <button
                key={l}
                type="button"
                className="link-chip-item"
                onClick={() => handleOpenWikiLink(l)}
              >
                <ArrowUpRight size={13} color="var(--text-soft)" style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {l}
                </span>
              </button>
            ))
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="section-caption">反向链接 ({noteDetail.backlinks.length})</span>
          {noteDetail.backlinks.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--text-soft)' }}>暂无反链</span>
          ) : (
            noteDetail.backlinks.map((b) => (
              <button
                key={b}
                type="button"
                className="link-chip-item"
                onClick={() => loadNote(b)}
              >
                <ArrowDownLeft size={13} color="var(--text-soft)" style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {b}
                </span>
              </button>
            ))
          )}
        </div>

        <button type="button" className="sync-footer-pill" onClick={() => setSyncOpen(true)}>
          <span className={`status-dot ${syncMeta.online ? 'online' : 'offline'}`} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {syncMeta.label}
          </span>
        </button>
      </div>
    </aside>
  );

  const inboxCardEl = (
    <main className="main-card">
      <div className="inbox-shell">
        <div className="inbox-layout">
          <div className="inbox-compose-card">
            <div style={{ marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Inbox size={19} />
                灵感速记收件箱
              </h2>
              <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-soft)', lineHeight: 1.55 }}>
                随时记下一句灵感，自动附带时间戳追加到 <code>Inbox.md</code>，之后可由 Agent 一键整理并提交 Diff 提案。
              </p>
            </div>

            <form onSubmit={handleSubmitInbox}>
              <textarea
                className="form-input"
                rows={5}
                placeholder="记下你的想法、阅读摘录或待办事项..."
                value={inboxText}
                onChange={(e) => setInboxText(e.target.value)}
                style={{ resize: 'vertical', marginBottom: 12, background: 'var(--bg-card)' }}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 12.5, color: 'var(--success-text)', fontWeight: 500 }}>
                  {inboxNotice}
                </span>
                <button type="submit" className="btn btn-primary" disabled={!inboxText.trim()}>
                  <Send size={14} />
                  写入 Inbox.md
                </button>
              </div>
            </form>
          </div>

          <div className="inbox-stream-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <span className="section-caption">Inbox.md 实时记录流</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  loadNote('Inbox.md');
                  setMainTab('editor');
                  if (isMobile) setMobileTab('view');
                }}
              >
                <Sparkles size={13} />
                在编辑器打开
              </button>
            </div>
            <MarkdownView
              content={inboxContent || '暂无收件箱记录'}
              theme={theme}
              hideLeadingTitle="Inbox 灵感收件箱"
              onOpenWikiLink={handleOpenWikiLink}
            />
          </div>
        </div>
      </div>
    </main>
  );

  const proposalsCardEl = (
    <main className="main-card">
      <ProposalsPane
        proposals={proposals}
        currentNotePath={activePath}
        onApprove={handleApproveProposal}
        onReject={handleRejectProposal}
        onCreateDemoProposal={handleCreateDemoProposal}
      />
    </main>
  );

  return (
    <div className="app-shell">
      {isMobile && (
        <header className="mobile-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <div className="brand-logo" style={{ width: 26, height: 26 }}>
              <BookOpen size={14} />
            </div>
            <span style={{ fontWeight: 700, fontSize: 14 }}>MarkLoom</span>
            <span className="pill-badge">{vaultName}</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="MCP 接入"
              onClick={() => setAgentOpen(true)}
            >
              <Bot size={16} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="切换深浅色主题"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
          </div>
        </header>
      )}

      <div className="desktop-frame">
        {!isMobile ? (
          <>
            {sidebarEl}
            {mainTab === 'proposals'
              ? proposalsCardEl
              : mainTab === 'inbox'
                ? inboxCardEl
                : editorCardEl}
            {inspectorRailEl}
          </>
        ) : (
          <>
            {mobileTab === 'notes' && sidebarEl}
            {mobileTab === 'view' && editorCardEl}
            {mobileTab === 'inbox' && inboxCardEl}
            {mobileTab === 'proposals' && proposalsCardEl}
          </>
        )}
      </div>

      {isMobile && (
        <nav className="mobile-nav" aria-label="移动端导航">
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
            审批 {pendingProposals.length > 0 ? `(${pendingProposals.length})` : ''}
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

      <CreateNoteModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreateNote}
      />

      <SyncModal
        open={syncOpen}
        onClose={() => setSyncOpen(false)}
        onSyncCompleted={() => refreshAll(activePath)}
        onConfigUpdated={(cfg) => setSyncConfig(cfg)}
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
              style={{ marginBottom: 14 }}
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
            bottom: isMobile ? 74 : 20,
            right: 22,
            background: 'var(--primary)',
            color: 'var(--primary-fg)',
            padding: '9px 15px',
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 500,
            boxShadow: 'var(--shadow-popover)',
            zIndex: 80,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
};
