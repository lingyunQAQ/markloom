import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, GitPullRequest, Sparkles, X } from 'lucide-react';
import type { ChangeProposal, DiffLine } from '../types';

interface ProposalsPaneProps {
  proposals: ChangeProposal[];
  currentNotePath: string;
  onApprove: (id: string, force?: boolean) => Promise<void>;
  onReject: (id: string) => Promise<void>;
  onCreateDemoProposal: () => Promise<void>;
}

const OP_LABEL: Record<ChangeProposal['operation'], string> = {
  create: '新建笔记',
  update: '更新全文',
  patch_section: '局部章节修改',
};

const STATUS_LABEL: Record<ChangeProposal['status'], string> = {
  pending: '待审阅',
  approved: '已合并',
  rejected: '已拒绝',
};

type DiffChunk =
  | { kind: 'line'; lineNo: number; line: DiffLine }
  | { kind: 'collapsed'; hiddenCount: number; startLine: number; endLine: number };

function buildContextChunks(lines: DiffLine[], contextRadius = 3): DiffChunk[] {
  const changedIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type !== 'unchanged') {
      changedIndices.push(i);
    }
  }

  // 若无变更行或全文改动极大，直接按行返回
  if (changedIndices.length === 0 || changedIndices.length === lines.length) {
    return lines.map((line, i) => ({ kind: 'line', lineNo: i + 1, line }));
  }

  const visible = new Array<boolean>(lines.length).fill(false);
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(lines.length - 1, idx + contextRadius);
    for (let k = start; k <= end; k++) {
      visible[k] = true;
    }
  }

  const chunks: DiffChunk[] = [];
  let i = 0;
  while (i < lines.length) {
    if (visible[i]) {
      chunks.push({ kind: 'line', lineNo: i + 1, line: lines[i] });
      i++;
    } else {
      const start = i;
      while (i < lines.length && !visible[i]) {
        i++;
      }
      const hiddenCount = i - start;
      if (hiddenCount <= 2) {
        for (let k = start; k < i; k++) {
          chunks.push({ kind: 'line', lineNo: k + 1, line: lines[k] });
        }
      } else {
        chunks.push({
          kind: 'collapsed',
          hiddenCount,
          startLine: start + 1,
          endLine: i,
        });
      }
    }
  }

  return chunks;
}

export const ProposalsPane: React.FC<ProposalsPaneProps> = ({
  proposals,
  currentNotePath,
  onApprove,
  onReject,
  onCreateDemoProposal,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'resolved'>('all');
  const [selectedId, setSelectedId] = useState<string>('');
  const [showFullDiff, setShowFullDiff] = useState(false);

  const filtered = useMemo(
    () =>
      proposals.filter((p) => {
        if (filter === 'pending') return p.status === 'pending';
        if (filter === 'resolved') return p.status !== 'pending';
        return true;
      }),
    [filter, proposals]
  );

  // 自动选择最相关的提案（优先待审阅）
  useEffect(() => {
    if (filtered.length === 0) {
      setSelectedId('');
      return;
    }
    if (!selectedId || !filtered.some((p) => p.id === selectedId)) {
      const firstPending = filtered.find((p) => p.status === 'pending');
      setSelectedId((firstPending ?? filtered[0]).id);
    }
  }, [filtered, selectedId]);

  const activeProposal = useMemo(
    () => filtered.find((p) => p.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId]
  );

  const diffChunks = useMemo(() => {
    if (!activeProposal) return [];
    if (showFullDiff) {
      return activeProposal.diff.lines.map((line, i) => ({
        kind: 'line' as const,
        lineNo: i + 1,
        line,
      }));
    }
    return buildContextChunks(activeProposal.diff.lines, 3);
  }, [activeProposal, showFullDiff]);

  const handleAction = async (fn: () => Promise<void>, id: string) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  const handleSimulate = async () => {
    setBusyId('demo');
    try {
      await onCreateDemoProposal();
      setShowFullDiff(false);
      // 下一轮 proposals 更新后自动切到最新一条
      setSelectedId('');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="proposals-shell">
      <div className="proposals-topbar">
        <div>
          <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 18, fontWeight: 700 }}>
            <GitPullRequest size={19} />
            Agent 变更审阅台（PR Diff）
          </h2>
          <p style={{ margin: '3px 0 0', fontSize: 12.5, color: 'var(--text-soft)' }}>
            MCP Agent 提交的改动先在此生成行级 Diff 提案，确认合并后才写入本地磁盘。
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="mode-tabs">
            <button
              type="button"
              className={`mode-tab ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              全部 ({proposals.length})
            </button>
            <button
              type="button"
              className={`mode-tab ${filter === 'pending' ? 'active' : ''}`}
              onClick={() => setFilter('pending')}
            >
              待审阅 ({proposals.filter((p) => p.status === 'pending').length})
            </button>
            <button
              type="button"
              className={`mode-tab ${filter === 'resolved' ? 'active' : ''}`}
              onClick={() => setFilter('resolved')}
            >
              已处理
            </button>
          </div>

          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={handleSimulate}
            disabled={busyId === 'demo'}
          >
            <Sparkles size={14} />
            模拟 Agent 提交提案
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 28 }}>
          <div
            style={{
              maxWidth: 460,
              padding: 28,
              borderRadius: 14,
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-subtle)',
              textAlign: 'center',
              color: 'var(--text-soft)',
            }}
          >
            <p style={{ margin: '0 0 8px', fontSize: 14.5, fontWeight: 600, color: 'var(--text)' }}>
              当前暂无符合条件的 Agent 变更提案
            </p>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
              点击右上角「模拟 Agent 提交提案」（基于 <code>{currentNotePath || 'Inbox.md'}</code> 生成测试 Diff），或接入 Claude Code / Cursor / Antigravity 后自动接收。
            </p>
          </div>
        </div>
      ) : (
        <div className="proposals-body">
          <div className="proposals-list-col" aria-label="提案列表">
            {filtered.map((p) => {
              const isSelected = activeProposal?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`proposal-list-item ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedId(p.id);
                    setShowFullDiff(false);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {p.targetPath}
                    </span>
                    <span
                      className={`pill-badge ${
                        p.status === 'pending'
                          ? 'pill-badge-warn'
                          : p.status === 'approved'
                            ? 'pill-badge-success'
                            : 'pill-badge-danger'
                      }`}
                    >
                      {STATUS_LABEL[p.status]}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-soft)', lineHeight: 1.4 }}>
                    {p.reason}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                    <span style={{ color: 'var(--text-soft)' }}>
                      <code>{p.author}</code> · {OP_LABEL[p.operation]}
                    </span>
                    <span>
                      <span style={{ color: 'var(--success-text)', fontWeight: 600 }}>+{p.diff.addedCount}</span>
                      {' / '}
                      <span style={{ color: 'var(--danger)', fontWeight: 600 }}>-{p.diff.removedCount}</span>
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {activeProposal && (
            <div className="proposals-detail-col">
              <div className="proposals-detail-head">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14.5 }}>{activeProposal.targetPath}</strong>
                    <span className="pill-badge">{OP_LABEL[activeProposal.operation]}</span>
                    {activeProposal.sectionHeading && (
                      <span className="pill-badge">章节: {activeProposal.sectionHeading}</span>
                    )}
                    <span
                      className={`pill-badge ${
                        activeProposal.status === 'pending'
                          ? 'pill-badge-warn'
                          : activeProposal.status === 'approved'
                            ? 'pill-badge-success'
                            : 'pill-badge-danger'
                      }`}
                    >
                      {STATUS_LABEL[activeProposal.status]}
                    </span>
                  </div>
                  <div style={{ marginTop: 4, fontSize: 12.5, color: 'var(--text-soft)' }}>
                    来源：<code>{activeProposal.author}</code> · {activeProposal.reason} ·{' '}
                    <span style={{ color: 'var(--success-text)', fontWeight: 600 }}>
                      +{activeProposal.diff.addedCount}
                    </span>{' '}
                    /{' '}
                    <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                      -{activeProposal.diff.removedCount}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowFullDiff((v) => !v)}
                  >
                    {showFullDiff ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {showFullDiff ? '仅看变更上下文' : '展开全文'}
                  </button>

                  {activeProposal.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-success"
                        disabled={busyId === activeProposal.id}
                        onClick={() => handleAction(() => onApprove(activeProposal.id, false), activeProposal.id)}
                      >
                        <Check size={14} />
                        批准合并
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busyId === activeProposal.id}
                        onClick={() => handleAction(() => onReject(activeProposal.id), activeProposal.id)}
                      >
                        <X size={14} />
                        拒绝
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="diff-box">
                {diffChunks.map((chunk, idx) =>
                  chunk.kind === 'collapsed' ? (
                    <button
                      key={`col-${idx}`}
                      type="button"
                      className="diff-collapse-bar"
                      onClick={() => setShowFullDiff(true)}
                    >
                      <span>⋯ 已折叠第 {chunk.startLine}–{chunk.endLine} 行（共 {chunk.hiddenCount} 行未改动上下文），点击展开全文</span>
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
          )}
        </div>
      )}
    </div>
  );
};
