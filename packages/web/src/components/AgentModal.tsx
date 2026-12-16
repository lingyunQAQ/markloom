import React, { useEffect, useState } from 'react';
import { Bot, Check, Copy, X } from 'lucide-react';
import { api } from '../api';
import type { McpSnippetResponse } from '../types';

interface AgentModalProps {
  open: boolean;
  onClose: () => void;
}

export const AgentModal: React.FC<AgentModalProps> = ({ open, onClose }) => {
  const [data, setData] = useState<McpSnippetResponse | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      api.getMcpSnippet().then(setData).catch(() => {});
    }
  }, [open]);

  if (!open) return null;

  const jsonText = data ? JSON.stringify(data.snippet, null, 2) : '加载中...';

  const handleCopy = () => {
    navigator.clipboard?.writeText(jsonText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bot size={18} />
            接入 AI Agent（MCP + Skills）
          </h3>
          <button type="button" className="btn btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
          将下方配置添加到 <strong>Claude Code / Cursor / Antigravity</strong> 的 MCP 配置中，Agent 即可读写检索笔记并通过 PR 式提案提交修改。
        </p>

        <div style={{ position: 'relative', marginBottom: 16 }}>
          <pre
            style={{
              background: 'var(--code-bg)',
              color: 'var(--code-text)',
              padding: 14,
              borderRadius: 10,
              fontSize: 12.5,
              overflowX: 'auto',
              margin: 0,
            }}
          >
            {jsonText}
          </pre>
          <button
            type="button"
            className="copy-code-btn"
            style={{ top: 10, right: 10, display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={handleCopy}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? '已复制' : '复制 JSON'}
          </button>
        </div>

        <h4 style={{ margin: '0 0 8px', fontSize: 13.5 }}>内置协作 Skills（位于仓库 skills/ 目录）</h4>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {data?.skills.map((s) => (
            <div
              key={s.name}
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--bg)',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13 }}>
                {s.title} <code style={{ fontWeight: 400, fontSize: 12 }}>{s.name}</code>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-soft)', marginTop: 2 }}>{s.description}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
