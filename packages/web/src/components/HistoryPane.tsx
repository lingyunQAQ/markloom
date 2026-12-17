import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  FileWarning,
  GitCommitHorizontal,
  RefreshCw,
  RotateCcw,
  Sparkles,
  User,
} from 'lucide-react';
import { api } from '../api';
import type {
  CommitAuthorType,
  CommitDetail,
  DocCommit,
  ExternalChangeItem,
} from '../types';
import { buildContextChunks } from '../utils/diff';

interface HistoryPaneProps {
  workspaceId: string;
  workspaceName: string;
  commits: DocCommit[];
  totalCount: number;
  hasMore: boolean;
  loadingMore: boolean;
  filterType: 'all' | CommitAuthorType;
  externalChangeCount: number;
  onFilterChange: (next: 'all' | CommitAuthorType) => Promise<void>;
  onLoadMore: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onRollbackCompleted: (commit: DocCommit) => Promise<void>;
  onArchivedExternal: (commit: DocCommit | null) => Promise<void>;
  onToast: (msg: string) => void;
}

const SOURCE_LABEL: Record<string, string> = {
  web: '编辑器保存',
  mcp: 'Agent 直写',
  proposal: 'PR 审批合并',
  inbox_claim: '灵感认领',
  inbox: '项目收件箱',
  external_scan: '外部改动归档',
  rollback: '版本回滚',
  sync: '云同步',
  system: '基线初始化',
};

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const HistoryPane: React.FC<HistoryPaneProps> = ({
  workspaceId,
  workspaceName,
  commits,
  totalCount,
  hasMore,
  loadingMore,
  filterType,
  externalChangeCount,
  onFilterChange,
  onLoadMore,
  onRefresh,
  onRollbackCompleted,
  onArchivedExternal,
  onToast,
}) => {
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [showFullDiff, setShowFullDiff] = useState(false);
  const [confirmRollbackId, setConfirmRollbackId] = useState('');
  const [busyRollback, setBusyRollback] = useState(false);

  const [externalExpanded, setExternalExpanded] = useState(false);
  const [externalItems, setExternalItems] = useState<ExternalChangeItem[]>([]);
  const [externalActorName, setExternalActorName] = useState('external-agent');
  const [busyArchive, setBusyArchive] = useState(false);

  const filteredCommits = commits;

  useEffect(() => {
    if (filteredCommits.length === 0) {
      setSelectedId('');
      setDetail(null);
      return;
    }
    if (!selectedId || !filteredCommits.some((c) => c.id === selectedId)) {
      setSelectedId(filteredCommits[0].id);
    }
  }, [filteredCommits, selectedId]);

  useEffect(() => {
    setConfirmRollbackId('');
    setShowFullDiff(false);
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    api
      .getCommitDetail(selectedId, workspaceId)
      .then((res) => {
        if (!cancelled) setDetail(res.commit);
      })
      .catch((err) => {
        if (!cancelled) {
          onToast(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, workspaceId, onToast]);

  useEffect(() => {
    if (!externalExpanded || externalChangeCount === 0) {
      setExternalItems([]);
      return;
    }
    api
      .getExternalChanges(workspaceId)
      .then((res) => setExternalItems(res.changes))
      .catch(() => setExternalItems([]));
  }, [externalExpanded, externalChangeCount, workspaceId]);

  const handleArchiveExternal = async () => {
    setBusyArchive(true);
    try {
      const res = await api.archiveExternalChanges(workspaceId, {
        authorName: externalActorName.trim() || 'external-agent',
      });
      setExternalExpanded(false);
      setExternalItems([]);
      await onArchivedExternal(res.commit);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyArchive(false);
    }
  };

  const handleRollback = async (commitId: string) => {
    if (confirmRollbackId !== commitId) {
      setConfirmRollbackId(commitId);
      setTimeout(() => setConfirmRollbackId((prev) => (prev === commitId ? '' : prev)), 3500);
      return;
    }
    setBusyRollback(true);
    try {
      const res = await api.rollbackCommit(commitId, workspaceId);
      setConfirmRollbackId('');
      await onRollbackCompleted(res.commit);
      setSelectedId(res.commit.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRollback(false);
    }
  };

  return (
    <div className="proposals-shell">
      <div className="proposals-topbar">
        <div>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 18, fontWeight: 700 }}>
            <GitCommitHorizontal size={19} />
            文档线性提交历史（{workspaceName}）
          </h2>
          <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--text-soft)' }}>
            清晰记录人类协作者与每个 AI Agent 的全部文档变更，支持逐文件 Diff 与一键无损回滚。
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="mode-tabs">
            <button
              type="button"
              className={`mode-tab ${filterType === 'all' ? 'active' : ''}`}
              onClick={() => onFilterChange('all')}
            >
              全部 ({totalCount})
            </button>
            <button
              type="button"
              className={`mode-tab ${filterType === 'agent' ? 'active' : ''}`}
              onClick={() => onFilterChange('agent')}
            >
              仅 Agent
            </button>
            <button
              type="button"
              className={`mode-tab ${filterType === 'human' ? 'active' : ''}`}
              onClick={() => onFilterChange('human')}
            >
              仅人类
            </button>
          </div>

          <button type="button" className="btn btn-sm" onClick={() => onRefresh()}>
            <RefreshCw size={13} />
            刷新扫描
          </button>
        </div>
      </div>

      {externalChangeCount > 0 && (
        <div className="external-changes-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <FileWarning size={16} color="var(--warn)" />
              <span>
                检测到 <strong>{externalChangeCount}</strong> 篇磁盘文档被外部工具或外部 Agent 直接修改（尚未记入提交图）
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="form-input"
                style={{ width: 150, padding: '4px 8px', fontSize: 12.5 }}
                value={externalActorName}
                onChange={(e) => setExternalActorName(e.target.value)}
                placeholder="归档来源名"
                aria-label="外部改动来源名称"
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setExternalExpanded((v) => !v)}
              >
                {externalExpanded ? '收起预览' : '查看改动'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busyArchive}
                onClick={handleArchiveExternal}
              >
                {busyArchive ? '归档中...' : '一键归档为提交'}
              </button>
            </div>
          </div>

          {externalExpanded && externalItems.length > 0 && (
            <div className="external-preview-list">
              {externalItems.map((item) => (
                <div key={item.path} className="external-preview-chip">
                  <code>{item.path}</code>
                  <span style={{ color: 'var(--success-text)' }}>+{item.addedCount}</span>
                  <span>/</span>
                  <span style={{ color: 'var(--danger)' }}>-{item.removedCount}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {filteredCommits.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 28 }}>
          <div
            style={{
              maxWidth: 440,
              padding: 24,
              borderRadius: 14,
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-subtle)',
              textAlign: 'center',
              color: 'var(--text-soft)',
            }}
          >
            暂无符合条件的提交记录。编辑笔记或由 Agent 写入文档后，会自动在此绘制线性提交历史图。
          </div>
        </div>
      ) : (
        <div className="proposals-body">
          <div className="proposals-list-col history-graph-col" aria-label="线性提交历史图">
            {filteredCommits.map((c, idx) => {
              const isSelected = selectedId === c.id;
              const totalAdded = c.changes.reduce((sum, ch) => sum + ch.addedCount, 0);
              const totalRemoved = c.changes.reduce((sum, ch) => sum + ch.removedCount, 0);
              const nodeTone =
                c.source === 'rollback'
                  ? 'rollback'
                  : c.author.type === 'agent'
                    ? 'agent'
                    : c.author.type === 'human'
                      ? 'human'
                      : 'system';

              return (
                <button
                  key={c.id}
                  type="button"
                  className={`commit-node-row ${isSelected ? 'active' : ''}`}
                  onClick={() => setSelectedId(c.id)}
                >
                  <div className="commit-rail" aria-hidden="true">
                    {idx > 0 && <span className="commit-line-top" />}
                    <span className={`commit-dot ${nodeTone}`} />
                    {idx < filteredCommits.length - 1 && <span className="commit-line-bottom" />}
                  </div>

                  <div className="commit-card-body">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span className="commit-hash">{c.shortId}</span>
                      <span style={{ fontSize: 11, color: 'var(--text-soft)' }}>
                        {formatShortTime(c.createdAt)}
                      </span>
                    </div>

                    <div className="commit-msg">{c.message}</div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                      <span className={`actor-badge actor-${nodeTone}`}>
                        {c.source === 'rollback' ? (
                          <RotateCcw size={11} />
                        ) : c.author.type === 'agent' ? (
                          <Bot size={11} />
                        ) : c.author.type === 'human' ? (
                          <User size={11} />
                        ) : (
                          <Sparkles size={11} />
                        )}
                        <span>{c.author.name}</span>
                      </span>

                      <span style={{ fontSize: 11.5, fontFamily: 'var(--font-mono)' }}>
                        <span style={{ color: 'var(--success-text)', fontWeight: 600 }}>+{totalAdded}</span>
                        {' / '}
                        <span style={{ color: 'var(--danger)', fontWeight: 600 }}>-{totalRemoved}</span>
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
            {hasMore && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ width: '100%', justifyContent: 'center', marginTop: 6 }}
                disabled={loadingMore}
                onClick={() => onLoadMore()}
              >
                {loadingMore ? '加载中...' : `加载更早提交（已显示 ${commits.length} / 共 ${totalCount} 条）`}
              </button>
            )}
          </div>

          <div className="proposals-detail-col">
            {loadingDetail && !detail ? (
              <div style={{ padding: 24, color: 'var(--text-soft)', fontSize: 13 }}>正在加载提交详情...</div>
            ) : detail ? (
              <>
                <div className="proposals-detail-head">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="commit-hash" style={{ fontSize: 12.5 }}>{detail.shortId}</span>
                      <strong style={{ fontSize: 15 }}>{detail.message}</strong>
                      <span className="pill-badge">{SOURCE_LABEL[detail.source] ?? detail.source}</span>
                    </div>
                    <div style={{ marginTop: 5, fontSize: 12.5, color: 'var(--text-soft)' }}>
                      提交者：<strong>{detail.author.name}</strong>
                      {detail.reviewedBy && ` · 审批人：${detail.reviewedBy.name}`}
                      {' · '}共改动 {detail.changes.length} 篇文档 · {new Date(detail.createdAt).toLocaleString('zh-CN')}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowFullDiff((v) => !v)}
                    >
                      {showFullDiff ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      {showFullDiff ? '折叠未改动行' : '展开全文'}
                    </button>

                    {detail.source !== 'system' && (
                      <button
                        type="button"
                        className={`btn btn-sm ${confirmRollbackId === detail.id ? 'btn-danger' : ''}`}
                        disabled={busyRollback}
                        onClick={() => handleRollback(detail.id)}
                      >
                        <RotateCcw size={13} />
                        {busyRollback
                          ? '回滚中...'
                          : confirmRollbackId === detail.id
                            ? '确认撤销并生成回滚提交?'
                            : '撤销此次提交'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="diff-box" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {detail.fileDiffs.map((file) => {
                    const chunks = buildContextChunks(file.diff.lines, showFullDiff, 3);
                    return (
                      <div key={file.path} className="commit-file-card">
                        <div className="commit-file-head">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                            <span className="pill-badge">
                              {file.action === 'create' ? '新建' : file.action === 'delete' ? '删除' : '修改'}
                            </span>
                            <code style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {file.path}
                            </code>
                          </div>
                          <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                            <span style={{ color: 'var(--success-text)', fontWeight: 600 }}>+{file.addedCount}</span>
                            {' / '}
                            <span style={{ color: 'var(--danger)', fontWeight: 600 }}>-{file.removedCount}</span>
                          </span>
                        </div>

                        <div>
                          {chunks.map((chunk, idx) =>
                            chunk.kind === 'collapsed' ? (
                              <button
                                key={`col-${idx}`}
                                type="button"
                                className="diff-collapse-bar"
                                onClick={() => setShowFullDiff(true)}
                              >
                                <span>
                                  ⋯ 已折叠第 {chunk.startLine}–{chunk.endLine} 行（共 {chunk.hiddenCount} 行未改动上下文），点击展开
                                </span>
                              </button>
                            ) : (
                              <div key={`ln-${chunk.lineNo}`} className={`diff-line ${chunk.line.type}`}>
                                <span className="diff-gutter">{chunk.lineNo}</span>
                                <span>
                                  {chunk.line.type === 'added' ? '+ ' : chunk.line.type === 'removed' ? '- ' : '  '}
                                  {chunk.line.value || ' '}
                                </span>
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
};
