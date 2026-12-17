import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Columns2,
  Eye,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  GitCommitHorizontal,
  GitPullRequest,
  ImagePlus,
  Inbox,
  Link2,
  ListTree,
  LogOut,
  Moon,
  PanelRight,
  PenLine,
  Plus,
  Save,
  Search,
  Send,
  Settings2,
  Sparkles,
  Sun,
  Trash2,
  Users,
  Wifi,
} from 'lucide-react';
import {
  api,
  ApiError,
  flushOfflineIdeas,
  getOfflineIdeas,
  getRuntimeConnectionMode,
  getSavedServerUrl,
  getSavedToken,
  isCapacitorNative,
  setRuntimeConnectionMode,
  setSavedServerUrl,
  setSavedToken,
} from './api';
import { AgentModal } from './components/AgentModal';
import { AuthModal } from './components/AuthModal';
import { ConnectionModal } from './components/ConnectionModal';
import { CreateNoteModal } from './components/CreateNoteModal';
import { HistoryPane } from './components/HistoryPane';
import { MarkdownView } from './components/MarkdownView';
import { ProposalsPane } from './components/ProposalsPane';
import { SyncModal } from './components/SyncModal';
import { WorkspaceModal } from './components/WorkspaceModal';
import type {
  ChangeProposal,
  CommitAuthorType,
  ConflictInfo,
  DocCommit,
  InboxIdea,
  MaskedSyncConfig,
  NoteDetail,
  NoteMeta,
  PublicUser,
  RuntimeConnectionMode,
  SearchHit,
  ServerDeployMode,
  SyncStatusInfo,
  TreeNode,
  WorkspaceSummary,
} from './types';

type ViewMode = 'preview' | 'split' | 'edit';
type MainTab = 'editor' | 'history' | 'proposals' | 'inbox';
type MobileTab = 'notes' | 'view' | 'inbox' | 'history' | 'proposals';

const ACTIVE_WORKSPACE_KEY = 'markloom_active_workspace';

interface LocalDraftRecord {
  content: string;
  savedAt: number;
}

function getDraftStorageKey(workspaceId: string, notePath: string): string {
  return `markloom_draft:${workspaceId}:${notePath}`;
}

function readLocalDraft(workspaceId: string, notePath: string): LocalDraftRecord | null {
  if (!workspaceId || !notePath) return null;
  try {
    const raw = localStorage.getItem(getDraftStorageKey(workspaceId, notePath));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalDraftRecord>;
    if (typeof parsed.content === 'string') {
      return {
        content: parsed.content,
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      };
    }
  } catch {
    // 忽略损坏草稿
  }
  return null;
}

function clearLocalDraft(workspaceId: string, notePath: string): void {
  if (!workspaceId || !notePath) return;
  localStorage.removeItem(getDraftStorageKey(workspaceId, notePath));
}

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

function describeSyncProvider(
  cfg: MaskedSyncConfig | null,
  deployMode: ServerDeployMode
): {
  label: string;
  shortStatus: string;
  online: boolean;
} {
  if (!cfg || cfg.provider === 'none') {
    return deployMode === 'server'
      ? { label: '云端备份 · 未启用', shortStatus: '服务端协同', online: true }
      : { label: '云同步 · 未启用', shortStatus: '仅本地存储', online: false };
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
  const [deployMode, setDeployMode] = useState<ServerDeployMode>('local');
  const [isSingleVaultMode, setIsSingleVaultMode] = useState(true);
  const [allowExternalPaths, setAllowExternalPaths] = useState(false);

  // 鉴权状态（local Token 或 server 多账号）
  const [needToken, setNeedToken] = useState(false);
  const [tokenInput, setTokenInput] = useState(getSavedToken());
  const [needsServerAuth, setNeedsServerAuth] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);
  const [accountManageOpen, setAccountManageOpen] = useState(false);

  // 多项目工作区状态
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(
    () => localStorage.getItem(ACTIVE_WORKSPACE_KEY) || ''
  );
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);

  // 笔记与编辑器状态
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
  const [conflictInfo, setConflictInfo] = useState<ConflictInfo | null>(null);
  const [recoverableDraft, setRecoverableDraft] = useState<LocalDraftRecord | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTargetPath, setMoveTargetPath] = useState('');
  const [movingNote, setMovingNote] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>('preview');
  const [mainTab, setMainTab] = useState<MainTab>('editor');
  const [mobileTab, setMobileTab] = useState<MobileTab>('view');
  const [inspectorOverride, setInspectorOverride] = useState<boolean | null>(null);
  const [activeTocIdx, setActiveTocIdx] = useState(0);

  // 提交历史与审批提案（支持游标按页加载）
  const [commits, setCommits] = useState<DocCommit[]>([]);
  const [commitsTotalCount, setCommitsTotalCount] = useState(0);
  const [commitsNextCursor, setCommitsNextCursor] = useState<string | null>(null);
  const [commitsHasMore, setCommitsHasMore] = useState(false);
  const [historyFilterType, setHistoryFilterType] = useState<'all' | CommitAuthorType>('all');
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [externalChangeCount, setExternalChangeCount] = useState(0);
  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [dismissedBannerIds, setDismissedBannerIds] = useState<Record<string, boolean>>({});
  const [syncConfig, setSyncConfig] = useState<MaskedSyncConfig | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusInfo | null>(null);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeConnectionMode>(() =>
    getRuntimeConnectionMode()
  );
  const [remoteServerUrl, setRemoteServerUrl] = useState<string>(() => getSavedServerUrl());
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [offlineIdeasCount, setOfflineIdeasCount] = useState<number>(() => getOfflineIdeas().length);
  const isNativeApp = isCapacitorNative();

  // 全局随手一记（先丢后认领，支持热冷游标分页）
  const [ideas, setIdeas] = useState<InboxIdea[]>([]);
  const [totalOpenIdeas, setTotalOpenIdeas] = useState(0);
  const [totalClaimedIdeas, setTotalClaimedIdeas] = useState(0);
  const [ideasNextCursor, setIdeasNextCursor] = useState<string | null>(null);
  const [ideasHasMore, setIdeasHasMore] = useState(false);
  const [loadingMoreIdeas, setLoadingMoreIdeas] = useState(false);
  const [ideaFilter, setIdeaFilter] = useState<'open' | 'claimed' | 'all'>('open');
  const [inboxText, setInboxText] = useState('');
  const [inboxNotice, setInboxNotice] = useState('');
  const [claimTargets, setClaimTargets] = useState<Record<string, string>>({});
  const [claimModes, setClaimModes] = useState<Record<string, 'append_inbox' | 'create_note'>>({});
  const [claimingId, setClaimingId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('markloom_theme', theme);
  }, [theme]);

  useEffect(() => {
    setInspectorOverride(null);
  }, [viewMode]);

  useEffect(() => {
    setConfirmDelete(false);
    setConflictInfo(null);
  }, [activePath, activeWorkspaceId]);

  // 编辑时防抖自动保存本地草稿，防止误刷新/误关闭丢稿
  useEffect(() => {
    if (!dirty || !activeWorkspaceId || !activePath) return;
    const timer = setTimeout(() => {
      try {
        const record: LocalDraftRecord = { content: draftContent, savedAt: Date.now() };
        localStorage.setItem(getDraftStorageKey(activeWorkspaceId, activePath), JSON.stringify(record));
      } catch {
        // 忽略存储配额异常
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [activePath, activeWorkspaceId, dirty, draftContent]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, activeWorkspaceId]
  );

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        if (deployMode === 'server') {
          setNeedsServerAuth(true);
        } else {
          setNeedToken(true);
        }
        return;
      }
      showToast(err instanceof Error ? err.message : String(err));
    },
    [deployMode, showToast]
  );

  const loadNote = useCallback(
    async (relPath: string, wid: string) => {
      try {
        const res = await api.readNote(relPath, wid);
        setActivePath(res.note.path);
        setNoteDetail(res.note);
        setDraftContent(res.note.content);
        setDirty(false);
        setConflictInfo(null);
        setActiveTocIdx(0);
        const savedDraft = readLocalDraft(wid, res.note.path);
        if (savedDraft && savedDraft.content !== res.note.content) {
          setRecoverableDraft(savedDraft);
        } else {
          if (savedDraft) clearLocalDraft(wid, res.note.path);
          setRecoverableDraft(null);
        }
        if (previewScrollRef.current) {
          previewScrollRef.current.scrollTop = 0;
        }
      } catch (err) {
        handleApiError(err);
      }
    },
    [handleApiError]
  );

  const loadWorkspaceData = useCallback(
    async (
      wid: string,
      preferredPath?: string,
      historyFilter: 'all' | CommitAuthorType = historyFilterType
    ) => {
      const [notesRes, propRes, historyRes, syncRes, syncStatusRes] = await Promise.all([
        api.listNotes({ workspaceId: wid, q: searchQuery || undefined, tag: activeTag || undefined }),
        api.listProposals(undefined, wid),
        api.listHistory({
          workspaceId: wid,
          limit: 30,
          authorType: historyFilter === 'all' ? undefined : historyFilter,
        }),
        api.getSyncConfig(wid).catch(() => null),
        api.getSyncStatus(wid).catch(() => null),
      ]);

      setNotes(notesRes.notes);
      setTree(notesRes.tree);
      setTags(notesRes.tags);
      setHits(notesRes.hits);
      setProposals(propRes.proposals);
      setCommits(historyRes.commits);
      setCommitsTotalCount(historyRes.totalCount);
      setCommitsNextCursor(historyRes.nextCursor);
      setCommitsHasMore(historyRes.hasMore);
      setExternalChangeCount(historyRes.externalChangeCount);
      if (syncRes) {
        setSyncConfig(syncRes.config);
      } else {
        setSyncConfig(null);
      }
      if (syncStatusRes) {
        setSyncStatus(syncStatusRes.status);
      } else {
        setSyncStatus(null);
      }

      const target =
        preferredPath && notesRes.notes.some((n) => n.path === preferredPath)
          ? preferredPath
          : activePath && notesRes.notes.some((n) => n.path === activePath)
            ? activePath
            : notesRes.notes.find((n) => n.path.includes('欢迎'))?.path ||
              notesRes.notes[0]?.path ||
              '';

      if (target) {
        await loadNote(target, wid);
      } else {
        setActivePath('');
        setNoteDetail(null);
        setDraftContent('');
        setDirty(false);
      }
    },
    [activePath, activeTag, historyFilterType, loadNote, searchQuery]
  );

  const refreshIdeas = useCallback(
    async (statusOverride?: 'open' | 'claimed' | 'all') => {
      const targetStatus = statusOverride ?? ideaFilter;
      const res = await api.listIdeas({ status: targetStatus, limit: 30 });
      setIdeas(res.ideas);
      setTotalOpenIdeas(res.totalOpen);
      setTotalClaimedIdeas(res.totalClaimed);
      setIdeasNextCursor(res.nextCursor);
      setIdeasHasMore(res.hasMore);
    },
    [ideaFilter]
  );

  const handleLoadMoreIdeas = async () => {
    if (!ideasNextCursor || loadingMoreIdeas) return;
    setLoadingMoreIdeas(true);
    try {
      const res = await api.listIdeas({
        status: ideaFilter,
        limit: 30,
        cursor: ideasNextCursor,
      });
      setIdeas((prev) => [...prev, ...res.ideas]);
      setTotalOpenIdeas(res.totalOpen);
      setTotalClaimedIdeas(res.totalClaimed);
      setIdeasNextCursor(res.nextCursor);
      setIdeasHasMore(res.hasMore);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoadingMoreIdeas(false);
    }
  };

  const handleChangeHistoryFilter = async (nextFilter: 'all' | CommitAuthorType) => {
    setHistoryFilterType(nextFilter);
    if (!activeWorkspaceId) return;
    try {
      const res = await api.listHistory({
        workspaceId: activeWorkspaceId,
        limit: 30,
        authorType: nextFilter === 'all' ? undefined : nextFilter,
      });
      setCommits(res.commits);
      setCommitsTotalCount(res.totalCount);
      setCommitsNextCursor(res.nextCursor);
      setCommitsHasMore(res.hasMore);
      setExternalChangeCount(res.externalChangeCount);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleLoadMoreHistory = async () => {
    if (!activeWorkspaceId || !commitsNextCursor || loadingMoreHistory) return;
    setLoadingMoreHistory(true);
    try {
      const res = await api.listHistory({
        workspaceId: activeWorkspaceId,
        limit: 30,
        cursor: commitsNextCursor,
        authorType: historyFilterType === 'all' ? undefined : historyFilterType,
      });
      setCommits((prev) => [...prev, ...res.commits]);
      setCommitsTotalCount(res.totalCount);
      setCommitsNextCursor(res.nextCursor);
      setCommitsHasMore(res.hasMore);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoadingMoreHistory(false);
    }
  };

  const refreshAll = useCallback(
    async (overrideWorkspaceId?: string, preferredPath?: string) => {
      try {
        const health = await api.health();
        setDeployMode(health.mode);
        setIsSingleVaultMode(health.isSingleVaultMode);
        setNeedsSetup(health.needsSetup);

        if (health.mode === 'server') {
          try {
            const meRes = await api.me();
            setCurrentUser(meRes.user);
            setNeedsServerAuth(false);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              setCurrentUser(null);
              setNeedsServerAuth(true);
              return;
            }
            throw err;
          }
        } else {
          setCurrentUser(null);
          setNeedsServerAuth(false);
        }

        const [wsRes] = await Promise.all([api.listWorkspaces(), refreshIdeas()]);
        setNeedToken(false);
        setWorkspaces(wsRes.workspaces);
        setAllowExternalPaths(wsRes.allowExternalPaths);

        const candidateId = overrideWorkspaceId || activeWorkspaceId || wsRes.defaultWorkspaceId;
        const resolvedId = wsRes.workspaces.some((w) => w.id === candidateId)
          ? candidateId
          : wsRes.workspaces[0]?.id || wsRes.defaultWorkspaceId;

        if (resolvedId) {
          setActiveWorkspaceId(resolvedId);
          localStorage.setItem(ACTIVE_WORKSPACE_KEY, resolvedId);
          await loadWorkspaceData(resolvedId, preferredPath);
        }
      } catch (err) {
        handleApiError(err);
      }
    },
    [activeWorkspaceId, handleApiError, loadWorkspaceData, refreshIdeas]
  );

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncOfflineQueue = useCallback(async () => {
    if (runtimeMode === 'standalone') return 0;
    const flushed = await flushOfflineIdeas();
    setOfflineIdeasCount(getOfflineIdeas().length);
    if (flushed > 0) {
      await refreshIdeas().catch(() => {});
      showToast(`已自动补传 ${flushed} 条离线随手一记`);
    }
    return flushed;
  }, [refreshIdeas, runtimeMode, showToast]);

  useEffect(() => {
    void syncOfflineQueue();
    const onOnline = () => {
      void syncOfflineQueue();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [syncOfflineQueue]);

  // 定时自动拉取云端增量变更（若已配置云同步且间隔 > 0）
  useEffect(() => {
    if (
      !activeWorkspaceId ||
      !syncConfig ||
      syncConfig.provider === 'none' ||
      !syncConfig.autoSyncIntervalSec ||
      syncConfig.autoSyncIntervalSec <= 0
    ) {
      return;
    }
    const intervalMs = Math.max(syncConfig.autoSyncIntervalSec * 1000, 15000);
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      api
        .runSync(activeWorkspaceId)
        .then(async (res) => {
          const statusRes = await api.getSyncStatus(activeWorkspaceId).catch(() => null);
          if (statusRes) setSyncStatus(statusRes.status);
          if (
            !dirty &&
            (res.report.downloaded.length > 0 || res.report.deletedLocal.length > 0)
          ) {
            await loadWorkspaceData(activeWorkspaceId, activePath);
          }
        })
        .catch(() => {
          api
            .getSyncStatus(activeWorkspaceId)
            .then((s) => setSyncStatus(s.status))
            .catch(() => {});
        });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [activePath, activeWorkspaceId, dirty, loadWorkspaceData, syncConfig]);

  // 搜索与标签防抖刷新
  useEffect(() => {
    if (!activeWorkspaceId || needsServerAuth || needToken) return;
    const timer = setTimeout(() => {
      api
        .listNotes({
          workspaceId: activeWorkspaceId,
          q: searchQuery || undefined,
          tag: activeTag || undefined,
        })
        .then((res) => {
          setNotes(res.notes);
          setTree(res.tree);
          setTags(res.tags);
          setHits(res.hits);
        })
        .catch(handleApiError);
    }, 160);
    return () => clearTimeout(timer);
  }, [activeTag, activeWorkspaceId, handleApiError, needToken, needsServerAuth, searchQuery]);

  const handleSwitchWorkspace = async (nextId: string) => {
    if (!nextId || nextId === activeWorkspaceId) return;
    if (dirty) {
      showToast('已切换项目（原未保存草稿未提交）');
    }
    setActiveWorkspaceId(nextId);
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, nextId);
    setActivePath('');
    setNoteDetail(null);
    setDraftContent('');
    setDirty(false);
    setSearchQuery('');
    setActiveTag('');
    setConflictInfo(null);
    setHistoryFilterType('all');
    try {
      await loadWorkspaceData(nextId, undefined, 'all');
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleSave = useCallback(
    async (force = false) => {
      if (!activePath || !activeWorkspaceId || saving) return;
      setSaving(true);
      try {
        await api.saveNote(activePath, draftContent, {
          workspaceId: activeWorkspaceId,
          expectedHash: force ? undefined : (noteDetail?.contentHash ?? null),
          force,
        });
        clearLocalDraft(activeWorkspaceId, activePath);
        setRecoverableDraft(null);
        setDirty(false);
        setConflictInfo(null);
        await loadWorkspaceData(activeWorkspaceId, activePath);
        showToast(force ? '已强制覆盖保存并生成提交记录' : '已保存并记录到提交历史');
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.data) {
          setConflictInfo({
            currentHash: (err.data.currentHash as string | null) ?? null,
            latestContent: String(err.data.latestContent ?? ''),
            diff: err.data.diff as ConflictInfo['diff'],
          });
          showToast('保存冲突：文档已被他人或 Agent 更新，请先在顶部选择处理方式');
        } else {
          handleApiError(err);
        }
      } finally {
        setSaving(false);
      }
    },
    [activePath, activeWorkspaceId, draftContent, handleApiError, loadWorkspaceData, noteDetail?.contentHash, saving, showToast]
  );

  // 保存为冲突副本
  const handleSaveConflictCopy = async () => {
    if (!activePath || !activeWorkspaceId) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const copyPath = activePath.replace(/\.md$/i, `.conflict-${stamp}.md`);
    try {
      await api.saveNote(copyPath, draftContent, {
        workspaceId: activeWorkspaceId,
        commitMessage: `保留冲突副本 ${copyPath}`,
      });
      setConflictInfo(null);
      setDirty(false);
      await loadWorkspaceData(activeWorkspaceId, copyPath);
      showToast(`已将你的修改另存为 ${copyPath}`);
    } catch (err) {
      handleApiError(err);
    }
  };

  // 全局快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setCreateOpen(false);
        setSyncOpen(false);
        setAgentOpen(false);
        setWorkspaceModalOpen(false);
        setAccountManageOpen(false);
        setMoveOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave]);

  const handleCreateNote = async (relPath: string, initialContent: string) => {
    if (!activeWorkspaceId) return;
    try {
      await api.saveNote(relPath, initialContent, { workspaceId: activeWorkspaceId });
      await loadWorkspaceData(activeWorkspaceId, relPath);
      setMainTab('editor');
      setViewMode(isMobile ? 'edit' : 'split');
      if (isMobile) setMobileTab('view');
      showToast(`已创建 ${relPath}`);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleDeleteNote = async () => {
    if (!activePath || !activeWorkspaceId) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3200);
      return;
    }
    try {
      await api.deleteNote(activePath, activeWorkspaceId);
      clearLocalDraft(activeWorkspaceId, activePath);
      setRecoverableDraft(null);
      setConfirmDelete(false);
      showToast(`已删除 ${activePath}`);
      await loadWorkspaceData(activeWorkspaceId);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleMoveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePath || !activeWorkspaceId || !moveTargetPath.trim() || movingNote) return;
    setMovingNote(true);
    try {
      const moved = await api.moveNote(activePath, moveTargetPath.trim(), activeWorkspaceId);
      clearLocalDraft(activeWorkspaceId, activePath);
      setMoveOpen(false);
      await loadWorkspaceData(activeWorkspaceId, moved.toPath);
      showToast(`已移动至 ${moved.toPath} 并记录到提交历史`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setMovingNote(false);
    }
  };

  const handleImageFileUpload = async (file: File) => {
    if (!activeWorkspaceId || uploadingImage) return;
    setUploadingImage(true);
    try {
      const uploaded = await api.uploadImage(file, activeWorkspaceId);
      insertMarkdownSnippet(`\n${uploaded.markdown}\n`);
      showToast(`图片已上传并插入：${uploaded.relPath}`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setUploadingImage(false);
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
      if (matched && activeWorkspaceId) {
        loadNote(matched.path, activeWorkspaceId);
        setMainTab('editor');
        if (isMobile) setMobileTab('view');
      } else {
        showToast(`未找到双链目标笔记：${target}`);
      }
    },
    [activeWorkspaceId, isMobile, loadNote, notes, showToast]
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
    if (!activeWorkspaceId) return;
    try {
      await api.approveProposal(id, force, activeWorkspaceId);
      showToast('已批准合并并记入线性提交图');
      await loadWorkspaceData(activeWorkspaceId, activePath);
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
    if (!activeWorkspaceId) return;
    try {
      await api.rejectProposal(id, undefined, activeWorkspaceId);
      showToast('已拒绝该变更提案');
      const propRes = await api.listProposals(undefined, activeWorkspaceId);
      setProposals(propRes.proposals);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleCreateDemoProposal = async () => {
    if (!activeWorkspaceId) return;
    const target = activePath || notes[0]?.path || 'Inbox.md';
    const current =
      target === activePath && draftContent
        ? draftContent
        : notes.find((n) => n.path === target)
          ? (await api.readNote(target, activeWorkspaceId)).note.content
          : '# Inbox';
    const addition = `${current.trimEnd()}\n\n## Agent 梳理建议\n\n- 已自动补充结构化摘要与待办追踪。\n- 可在审阅台直接确认合并，或点击拒绝保留原文。\n`;
    await api.createProposal(
      {
        targetPath: target,
        operation: notes.some((n) => n.path === target) ? 'update' : 'create',
        content: addition,
        author: 'note-polisher',
        reason: '补充结构化摘要与待办追踪章节',
      },
      activeWorkspaceId
    );
    const propRes = await api.listProposals(undefined, activeWorkspaceId);
    setProposals(propRes.proposals);
    showToast('已生成待审阅变更提案');
  };

  // 全局随手一记（无需选项目直接丢，断网自动离线暂存）
  const handleAddIdea = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!inboxText.trim()) return;
    try {
      const res = await api.addIdea(inboxText.trim(), isMobile ? 'mobile' : 'web');
      setInboxText('');
      if (res.queuedOffline) {
        setOfflineIdeasCount(getOfflineIdeas().length);
        setInboxNotice('当前无网络，已离线暂存本机，联网后将自动上传到服务器');
      } else {
        setInboxNotice('已丢入全局灵感池（稍后开工时再认领）');
        await refreshIdeas();
      }
      setTimeout(() => setInboxNotice(''), 2800);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleClaimIdea = async (idea: InboxIdea) => {
    const targetWid = claimTargets[idea.id] || activeWorkspaceId || workspaces[0]?.id;
    if (!targetWid) {
      showToast('请先创建一个项目工作区再认领');
      return;
    }
    const mode = claimModes[idea.id] || 'append_inbox';
    setClaimingId(idea.id);
    try {
      const res = await api.claimIdea(idea.id, { workspaceId: targetWid, mode });
      await refreshIdeas();
      if (targetWid === activeWorkspaceId) {
        await loadWorkspaceData(targetWid, res.notePath);
      }
      showToast(`已认领到「${res.idea.claimedWorkspaceName}」→ ${res.notePath}`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setClaimingId(null);
    }
  };

  const handleDeleteIdea = async (ideaId: string) => {
    try {
      await api.deleteIdea(ideaId);
      await refreshIdeas();
      showToast('已删除该条灵感');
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

  const openIdeasCount = totalOpenIdeas;
  const filteredIdeas = ideas;

  const activeBannerProposal = useMemo(() => {
    const candidates = pendingProposals.filter((p) => !dismissedBannerIds[p.id]);
    return candidates.find((p) => p.targetPath === activePath) || candidates[0] || null;
  }, [activePath, dismissedBannerIds, pendingProposals]);

  const syncMeta = useMemo(
    () => describeSyncProvider(syncConfig, deployMode),
    [syncConfig, deployMode]
  );
  const effectiveMode: ViewMode = isMobile && viewMode === 'split' ? 'preview' : viewMode;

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
            if (activeWorkspaceId) loadNote(node.path, activeWorkspaceId);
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
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="brand-title">MarkLoom</div>
            <div className="brand-sub">
              {deployMode === 'server' && currentUser
                ? `@${currentUser.username} · ${syncMeta.shortStatus}`
                : `${activeWorkspace?.name ?? '工作区'} · ${syncMeta.shortStatus}`}
            </div>
          </div>
          {deployMode === 'server' && currentUser && (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="团队账号与身份"
              onClick={() => setAccountManageOpen(true)}
            >
              <Users size={15} />
            </button>
          )}
        </div>
      )}

      {/* 项目工作区切换器 */}
      <div className="workspace-switcher">
        <select
          className="workspace-select"
          aria-label="选择项目工作区"
          value={activeWorkspaceId}
          onChange={(e) => handleSwitchWorkspace(e.target.value)}
        >
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title="项目工作区设置与新建"
          onClick={() => setWorkspaceModalOpen(true)}
        >
          <Settings2 size={15} />
        </button>
      </div>

      {activeWorkspace && (
        <button
          type="button"
          className="policy-strip"
          onClick={() => setWorkspaceModalOpen(true)}
          title="点击切换 Agent 写入策略"
        >
          <span>Agent 策略：</span>
          <strong>
            {activeWorkspace.agentPolicy === 'review' ? 'PR 审阅合并' : '放手直写自动提交'}
          </strong>
        </button>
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
              <span className="nav-item-label">随手一记（全局）</span>
            </span>
            {openIdeasCount > 0 && (
              <span className="pill-badge">{openIdeasCount} 待领</span>
            )}
          </button>

          <button
            type="button"
            className={`nav-item ${mainTab === 'history' ? 'active' : ''}`}
            onClick={() => setMainTab((t) => (t === 'history' ? 'editor' : 'history'))}
          >
            <span className="nav-item-left">
              <GitCommitHorizontal size={16} />
              <span className="nav-item-label">线性提交历史</span>
            </span>
            {externalChangeCount > 0 ? (
              <span className="pill-badge pill-badge-warn">+{externalChangeCount} 外部</span>
            ) : commitsTotalCount > 0 ? (
              <span style={{ fontSize: 11.5, color: 'var(--text-soft)' }}>{commitsTotalCount}</span>
            ) : null}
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

          <button type="button" className="nav-item" onClick={() => setConnectionOpen(true)}>
            <span className="nav-item-left">
              <Wifi size={16} />
              <span className="nav-item-label">
                {runtimeMode === 'standalone'
                  ? '独立本地 · 云盘直连'
                  : runtimeMode === 'remote-server'
                    ? '连接远程服务器'
                    : '运行模式与连接'}
              </span>
            </span>
            {offlineIdeasCount > 0 && (
              <span className="pill-badge pill-badge-warn">{offlineIdeasCount} 离线</span>
            )}
          </button>
        </nav>
      )}

      <div className="search-box">
        <Search size={14} color="var(--text-soft)" />
        <input
          ref={searchInputRef}
          placeholder="搜索当前项目..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {!isMobile && <kbd className="kbd-chip">⌘K</kbd>}
      </div>

      <div className="tag-filter-head">
        <span className="section-caption">项目文档 ({notes.length})</span>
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
                  if (activeWorkspaceId) loadNote(h.path, activeWorkspaceId);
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

          {deployMode === 'server' && currentUser ? (
            <button
              type="button"
              className="tag-collapse-btn"
              style={{ fontSize: 12, padding: '4px 6px' }}
              title="退出当前账号"
              onClick={() => {
                setSavedToken('');
                setCurrentUser(null);
                setNeedsServerAuth(true);
              }}
            >
              <LogOut size={13} />
              <span>切换账号</span>
            </button>
          ) : (
            <span style={{ fontSize: 11, color: 'var(--text-soft)', fontFamily: 'var(--font-mono)' }}>
              v0.2.0
            </span>
          )}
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
                <span>{activeWorkspace?.name ?? '项目'}</span>
                <span>/</span>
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
                onClick={() => handleSave(false)}
                disabled={!activePath || !dirty || saving}
              >
                <Save size={13} />
                {saving ? '保存中...' : '保存'}
              </button>

              <button
                type="button"
                className="btn btn-sm btn-icon"
                title="重命名或移动文档路径"
                disabled={!activePath}
                onClick={() => {
                  setMoveTargetPath(activePath);
                  setMoveOpen(true);
                }}
              >
                <FolderInput size={14} />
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

          {recoverableDraft && (
            <div className="agent-pr-banner" role="status">
              <div className="agent-pr-banner-left">
                <span className="status-dot warn" />
                <span>
                  检测到本地未保存草稿（保存于{' '}
                  {new Date(recoverableDraft.savedAt).toLocaleTimeString('zh-CN', {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                  ），是否恢复？
                </span>
              </div>
              <div className="agent-pr-banner-actions">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setDraftContent(recoverableDraft.content);
                    setDirty(true);
                    setRecoverableDraft(null);
                    if (effectiveMode === 'preview') setViewMode(isMobile ? 'edit' : 'split');
                    showToast('已恢复未保存草稿，请记得点击保存');
                  }}
                >
                  恢复草稿
                </button>
                <span style={{ color: 'var(--border-strong)' }}>/</span>
                <button
                  type="button"
                  className="link-btn link-btn-muted"
                  onClick={() => {
                    if (activeWorkspaceId && activePath) {
                      clearLocalDraft(activeWorkspaceId, activePath);
                    }
                    setRecoverableDraft(null);
                  }}
                >
                  丢弃草稿
                </button>
              </div>
            </div>
          )}

          {conflictInfo && (
            <div className="conflict-banner" role="alert">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <AlertTriangle size={16} color="var(--danger)" />
                <strong>并发保存冲突</strong>
                <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                  在你编辑期间，其他协作者或 Agent 已更新此文档（差异 +{conflictInfo.diff?.addedCount ?? 0} / -{conflictInfo.diff?.removedCount ?? 0} 行）
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    if (activeWorkspaceId && activePath) {
                      loadNote(activePath, activeWorkspaceId);
                    }
                  }}
                >
                  刷新为最新版
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleSaveConflictCopy}
                >
                  另存我的副本
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => handleSave(true)}
                >
                  强制覆盖保存
                </button>
              </div>
            </div>
          )}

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
              <button
                type="button"
                disabled={uploadingImage || !activeWorkspaceId}
                onClick={() => imageInputRef.current?.click()}
                title="上传图片（也支持直接在编辑区粘贴或拖拽图片）"
              >
                <ImagePlus size={12} style={{ verticalAlign: '-2px', marginRight: 3 }} />
                {uploadingImage ? '上传中...' : '图片'}
              </button>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) {
                    handleImageFileUpload(file);
                  }
                }}
              />
            </div>
            <textarea
              ref={textareaRef}
              className="editor-textarea"
              value={draftContent}
              placeholder="在此撰写 Markdown（支持直接粘贴/拖拽截图自动上传到 assets/）..."
              onChange={(e) => {
                setDraftContent(e.target.value);
                setDirty(true);
              }}
              onPaste={(e) => {
                const items = Array.from(e.clipboardData?.items ?? []);
                const imageItem = items.find((item) => item.type.startsWith('image/'));
                const file = imageItem?.getAsFile();
                if (file) {
                  e.preventDefault();
                  handleImageFileUpload(file);
                }
              }}
              onDragOver={(e) => {
                if (Array.from(e.dataTransfer?.items ?? []).some((i) => i.type.startsWith('image/'))) {
                  e.preventDefault();
                }
              }}
              onDrop={(e) => {
                const file = Array.from(e.dataTransfer?.files ?? []).find((f) =>
                  f.type.startsWith('image/')
                );
                if (file) {
                  e.preventDefault();
                  handleImageFileUpload(file);
                }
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
                workspaceId={activeWorkspaceId}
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
                onClick={() => activeWorkspaceId && loadNote(b, activeWorkspaceId)}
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
                随手一记 · 全局灵感池
              </h2>
              <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-soft)', lineHeight: 1.55 }}>
                无需先选项目目录，有想法直接丢上来；准备开工时在右侧认领进具体项目或直接删除。
              </p>
            </div>

            <form onSubmit={handleAddIdea}>
              <textarea
                className="form-input"
                rows={5}
                placeholder="随时记下架构点子、Bug 线索或零碎需求..."
                value={inboxText}
                onChange={(e) => setInboxText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleAddIdea();
                  }
                }}
                style={{ resize: 'vertical', marginBottom: 12, background: 'var(--bg-card)' }}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 12, color: 'var(--success-text)', fontWeight: 500 }}>
                  {inboxNotice || 'Ctrl+Enter 快速丢入'}
                </span>
                <button type="submit" className="btn btn-primary" disabled={!inboxText.trim()}>
                  <Send size={14} />
                  丢进灵感池
                </button>
              </div>
            </form>
          </div>

          <div className="inbox-stream-card">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
                marginBottom: 14,
              }}
            >
              <span className="section-caption">灵感池列表 ({filteredIdeas.length})</span>
              <div className="mode-tabs">
                <button
                  type="button"
                  className={`mode-tab ${ideaFilter === 'open' ? 'active' : ''}`}
                  onClick={() => {
                    setIdeaFilter('open');
                    refreshIdeas('open').catch(handleApiError);
                  }}
                >
                  待认领 ({totalOpenIdeas})
                </button>
                <button
                  type="button"
                  className={`mode-tab ${ideaFilter === 'claimed' ? 'active' : ''}`}
                  onClick={() => {
                    setIdeaFilter('claimed');
                    refreshIdeas('claimed').catch(handleApiError);
                  }}
                >
                  已认领 ({totalClaimedIdeas})
                </button>
                <button
                  type="button"
                  className={`mode-tab ${ideaFilter === 'all' ? 'active' : ''}`}
                  onClick={() => {
                    setIdeaFilter('all');
                    refreshIdeas('all').catch(handleApiError);
                  }}
                >
                  全部 ({totalOpenIdeas + totalClaimedIdeas})
                </button>
              </div>
            </div>

            {filteredIdeas.length === 0 ? (
              <div
                style={{
                  padding: '28px 16px',
                  textAlign: 'center',
                  color: 'var(--text-soft)',
                  fontSize: 13,
                  background: 'var(--bg-subtle)',
                  borderRadius: 12,
                }}
              >
                {ideaFilter === 'open'
                  ? '暂无待认领灵感。左侧想到什么直接先丢上来吧。'
                  : '暂无符合条件的灵感记录。'}
              </div>
            ) : (
              <div className="idea-list">
                {filteredIdeas.map((idea) => {
                  const selectedTarget = claimTargets[idea.id] || activeWorkspaceId || workspaces[0]?.id || '';
                  const selectedMode = claimModes[idea.id] || 'append_inbox';
                  return (
                    <div key={idea.id} className="idea-card">
                      <div className="idea-card-meta">
                        <span>
                          <strong>{idea.author.name}</strong> · {idea.source} ·{' '}
                          {new Date(idea.createdAt).toLocaleString('zh-CN')}
                        </span>
                        <span
                          className={`pill-badge ${
                            idea.status === 'open' ? 'pill-badge-warn' : 'pill-badge-success'
                          }`}
                        >
                          {idea.status === 'open' ? '待认领' : '已认领'}
                        </span>
                      </div>

                      <div className="idea-card-content">{idea.content}</div>

                      {idea.status === 'open' ? (
                        <div className="idea-card-actions">
                          <select
                            className="form-input idea-select"
                            aria-label="选择认领目标项目"
                            value={selectedTarget}
                            onChange={(e) =>
                              setClaimTargets((prev) => ({ ...prev, [idea.id]: e.target.value }))
                            }
                          >
                            {workspaces.map((ws) => (
                              <option key={ws.id} value={ws.id}>
                                {ws.name}
                              </option>
                            ))}
                          </select>

                          <select
                            className="form-input idea-select"
                            aria-label="选择认领方式"
                            value={selectedMode}
                            onChange={(e) =>
                              setClaimModes((prev) => ({
                                ...prev,
                                [idea.id]: e.target.value as 'append_inbox' | 'create_note',
                              }))
                            }
                          >
                            <option value="append_inbox">追加到项目 Inbox.md</option>
                            <option value="create_note">立项新建文档</option>
                          </select>

                          <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-success"
                              disabled={claimingId === idea.id || !selectedTarget}
                              onClick={() => handleClaimIdea(idea)}
                            >
                              <Check size={13} />
                              {claimingId === idea.id ? '认领中...' : '认领走'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => handleDeleteIdea(idea.id)}
                            >
                              <Trash2 size={13} />
                              删除
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="idea-card-claimed-foot">
                          <span>
                            已由 <strong>{idea.claimedBy}</strong> 认领至{' '}
                            <code>{idea.claimedWorkspaceName}</code> / <code>{idea.claimedNotePath}</code>
                          </span>
                          <div style={{ display: 'flex', gap: 8 }}>
                            {idea.claimedWorkspaceId && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={async () => {
                                  if (!idea.claimedWorkspaceId) return;
                                  setActiveWorkspaceId(idea.claimedWorkspaceId);
                                  localStorage.setItem(ACTIVE_WORKSPACE_KEY, idea.claimedWorkspaceId);
                                  await loadWorkspaceData(idea.claimedWorkspaceId, idea.claimedNotePath);
                                  setMainTab('editor');
                                  if (isMobile) setMobileTab('view');
                                }}
                              >
                                <Sparkles size={12} />
                                前往开工
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => handleDeleteIdea(idea.id)}
                            >
                              清除记录
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {ideasHasMore && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ alignSelf: 'center', marginTop: 4 }}
                    disabled={loadingMoreIdeas}
                    onClick={handleLoadMoreIdeas}
                  >
                    {loadingMoreIdeas ? '加载中...' : '加载更多灵感'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );

  const historyCardEl = (
    <main className="main-card">
      <HistoryPane
        workspaceId={activeWorkspaceId}
        workspaceName={activeWorkspace?.name ?? '当前项目'}
        commits={commits}
        totalCount={commitsTotalCount}
        hasMore={commitsHasMore}
        loadingMore={loadingMoreHistory}
        filterType={historyFilterType}
        externalChangeCount={externalChangeCount}
        onFilterChange={handleChangeHistoryFilter}
        onLoadMore={handleLoadMoreHistory}
        onRefresh={async () => {
          if (activeWorkspaceId) await loadWorkspaceData(activeWorkspaceId, activePath);
          showToast('已刷新线性提交历史');
        }}
        onRollbackCompleted={async (commit) => {
          if (activeWorkspaceId) await loadWorkspaceData(activeWorkspaceId, activePath);
          showToast(`已生成回滚提交 ${commit.shortId}`);
        }}
        onArchivedExternal={async (commit) => {
          if (activeWorkspaceId) await loadWorkspaceData(activeWorkspaceId, activePath);
          if (commit) {
            showToast(`外部改动已归档为提交 ${commit.shortId}`);
          }
        }}
        onToast={showToast}
      />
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
            <div className="brand-logo" style={{ width: 26, height: 26 }}>
              <BookOpen size={14} />
            </div>
            <select
              className="mobile-ws-select"
              aria-label="切换项目"
              value={activeWorkspaceId}
              onChange={(e) => handleSwitchWorkspace(e.target.value)}
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="运行模式与服务器连接"
              onClick={() => setConnectionOpen(true)}
            >
              <Wifi size={15} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="云同步设置"
              onClick={() => setSyncOpen(true)}
            >
              <Cloud size={15} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="项目工作区管理"
              onClick={() => setWorkspaceModalOpen(true)}
            >
              <Settings2 size={15} />
            </button>
            {deployMode === 'server' && currentUser && (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title="账号管理"
                onClick={() => setAccountManageOpen(true)}
              >
                <Users size={15} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="MCP 接入"
              onClick={() => setAgentOpen(true)}
            >
              <Bot size={15} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title="切换深浅色主题"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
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
              : mainTab === 'history'
                ? historyCardEl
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
            {mobileTab === 'history' && historyCardEl}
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
            <Folder size={17} />
            笔记
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'view' ? 'active' : ''}`}
            onClick={() => setMobileTab('view')}
          >
            <BookOpen size={17} />
            展示
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'inbox' ? 'active' : ''}`}
            onClick={() => setMobileTab('inbox')}
          >
            <Inbox size={17} />
            速记{openIdeasCount > 0 ? `(${openIdeasCount})` : ''}
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'history' ? 'active' : ''}`}
            onClick={() => setMobileTab('history')}
          >
            <GitCommitHorizontal size={17} />
            历史
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${mobileTab === 'proposals' ? 'active' : ''}`}
            onClick={() => setMobileTab('proposals')}
          >
            <GitPullRequest size={17} />
            审批{pendingProposals.length > 0 ? `(${pendingProposals.length})` : ''}
          </button>
        </nav>
      )}

      <CreateNoteModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreateNote}
      />

      {moveOpen && (
        <div className="modal-backdrop" onClick={() => setMoveOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>重命名 / 移动文档</h3>
            <p style={{ fontSize: 13, color: 'var(--text-soft)' }}>
              原路径：<code>{activePath}</code>（移动后将自动记入线性提交历史）
            </p>
            <form onSubmit={handleMoveNote}>
              <div className="form-group">
                <label>目标相对路径（须以 .md 结尾，可包含新文件夹）</label>
                <input
                  className="form-input"
                  value={moveTargetPath}
                  onChange={(e) => setMoveTargetPath(e.target.value)}
                  placeholder="例如：archive/设计规范-v2.md"
                  autoFocus
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setMoveOpen(false)}>
                  取消
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={movingNote || !moveTargetPath.trim() || moveTargetPath.trim() === activePath}
                >
                  {movingNote ? '移动中...' : '确认移动'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <SyncModal
        open={syncOpen}
        workspaceId={activeWorkspaceId}
        workspaceName={activeWorkspace?.name ?? '当前项目'}
        serverMode={deployMode === 'server'}
        standaloneMode={runtimeMode === 'standalone'}
        syncStatus={syncStatus}
        onClose={() => setSyncOpen(false)}
        onSyncCompleted={() =>
          activeWorkspaceId ? loadWorkspaceData(activeWorkspaceId, activePath) : Promise.resolve()
        }
        onConfigUpdated={(cfg) => setSyncConfig(cfg)}
      />

      <ConnectionModal
        open={connectionOpen}
        onClose={() => setConnectionOpen(false)}
        mode={runtimeMode}
        serverUrl={remoteServerUrl}
        savedToken={getSavedToken()}
        offlineCount={offlineIdeasCount}
        isNativeApp={isNativeApp}
        onApplyConnection={async (nextMode, nextServerUrl, nextToken) => {
          setRuntimeConnectionMode(nextMode);
          setRuntimeMode(nextMode);
          setSavedServerUrl(nextMode === 'remote-server' ? nextServerUrl : remoteServerUrl);
          if (nextMode === 'remote-server') {
            setRemoteServerUrl(nextServerUrl.trim().replace(/\/+$/, ''));
          }
          setSavedToken(nextToken);
          setTokenInput(nextToken);
          localStorage.removeItem(ACTIVE_WORKSPACE_KEY);
          setActiveWorkspaceId('');
          await refreshAll();
          if (nextMode !== 'standalone') {
            await syncOfflineQueue();
          }
          showToast(
            nextMode === 'standalone'
              ? '已切换到独立本地 + 云盘直连模式'
              : nextMode === 'remote-server'
                ? '已连接到远程 MarkLoom 服务器'
                : '已切换到当前主机直连模式'
          );
        }}
        onFlushOfflineIdeas={syncOfflineQueue}
      />

      <AgentModal
        open={agentOpen}
        workspaceId={activeWorkspaceId}
        onClose={() => setAgentOpen(false)}
      />

      <WorkspaceModal
        open={workspaceModalOpen}
        onClose={() => setWorkspaceModalOpen(false)}
        mode={deployMode}
        isSingleVaultMode={isSingleVaultMode}
        allowExternalPaths={allowExternalPaths}
        activeWorkspace={activeWorkspace}
        onUpdated={async (switchToId) => {
          await refreshAll(switchToId);
        }}
        onToast={showToast}
      />

      <AuthModal
        open={needsServerAuth || accountManageOpen}
        needsSetup={needsSetup}
        currentUser={currentUser}
        onClose={needsServerAuth ? undefined : () => setAccountManageOpen(false)}
        onAuthenticated={async (user) => {
          setCurrentUser(user);
          setNeedsServerAuth(false);
          setNeedsSetup(false);
          await refreshAll();
        }}
        onToast={showToast}
      />

      {needToken && deployMode === 'local' && (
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
