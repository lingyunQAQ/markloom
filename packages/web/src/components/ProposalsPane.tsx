import React, { useState } from 'react';
import { Check, GitPullRequest, Sparkles, X } from 'lucide-react';
import type { ChangeProposal } from '../types';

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

export const ProposalsPane: React.FC<ProposalsPaneProps> = ({
  proposals,
  currentNotePath,
  onApprove,
  onReject,
  onCreateDemoProposal,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'resolved'>('all');

  const filtered = proposals.filter((p) => {
    if (filter === 'pending') return p.status === 'pending';
    if (filter === 'resolved') return p.status !== 'pending';
    return true;
  });

  const handleAction = async (fn: () => Promise<void>, id: string) => {
    setBusyId(id);
    try {
      await fn();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="pane-scroll">
      <div className="pane-inner">
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 14,
            flexWrap: 'wrap',
            marginBottom: 20,
          }}
        >
          <div>
            <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 20, fontWeight: 700 }}>
              <GitPullRequest size={20} />
              Agent 变更审阅台（PR Diff）
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-soft)' }}>
              MCP Agent 通过 <code>propose_edit</code> 提交的改动均先在此生成行级 Diff 提案，确认合并后才正式落盘。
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
              className="btn btn-primary"
              onClick={() => handleAction(onCreateDemoProposal, 'demo')}
              disabled={busyId === 'demo'}
            >
              <Sparkles size={14} />
              模拟 Agent 提交提案
            </button>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div
            className="proposal-card"
            style={{ padding: 36, textAlign: 'center', color: 'var(--text-soft)' }}
          >
            <p style={{ margin: '0 0 8px', fontSize: 14, color: 'var(--text)' }}>
              当前暂无符合条件的 Agent 变更提案
            </p>
            <p style={{ margin: 0, fontSize: 13 }}>
              可点击右上角「模拟 Agent 提交提案」（基于 <code>{currentNotePath || 'Inbox.md'}</code> 生成测试 Diff），或接入 Claude Code / Cursor / Antigravity 后自动接收。
            </p>
          </div>
        ) : (
          filtered.map((p) => (
            <div key={p.id} className="proposal-card">
              <div className="proposal-header">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14 }}>{p.targetPath}</strong>
                    <span className="pill-badge">{OP_LABEL[p.operation]}</span>
                    {p.sectionHeading && <span className="pill-badge">章节: {p.sectionHeading}</span>}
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
                  <div style={{ marginTop: 5, fontSize: 12.5, color: 'var(--text-soft)' }}>
                    来源：<code>{p.author}</code> · 说明：{p.reason} ·{' '}
                    <span style={{ color: 'var(--success)', fontWeight: 600 }}>+{p.diff.addedCount}</span> /{' '}
                    <span style={{ color: 'var(--danger)', fontWeight: 600 }}>-{p.diff.removedCount}</span>
                  </div>
                </div>

                {p.status === 'pending' && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-success"
                      disabled={busyId === p.id}
                      onClick={() => handleAction(() => onApprove(p.id, false), p.id)}
                    >
                      <Check size={14} />
                      批准合并
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={busyId === p.id}
                      onClick={() => handleAction(() => onReject(p.id), p.id)}
                    >
                      <X size={14} />
                      拒绝
                    </button>
                  </div>
                )}
              </div>

              <div className="diff-box">
                {p.diff.lines.map((line, i) => (
                  <div key={i} className={`diff-line ${line.type}`}>
                    <span className="diff-gutter">{i + 1}</span>
                    <span>
                      {line.type === 'added' ? '+ ' : line.type === 'removed' ? '- ' : '  '}
                      {line.value || ' '}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
