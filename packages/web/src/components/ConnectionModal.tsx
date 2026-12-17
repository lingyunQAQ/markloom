import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Laptop, Loader2, RefreshCw, Smartphone, Wifi, X } from 'lucide-react';
import { testRemoteServerHealth } from '../api';
import type { RuntimeConnectionMode } from '../types';

interface ConnectionModalProps {
  open: boolean;
  onClose: () => void;
  mode: RuntimeConnectionMode;
  serverUrl: string;
  savedToken: string;
  offlineCount: number;
  isNativeApp: boolean;
  onApplyConnection: (
    nextMode: RuntimeConnectionMode,
    nextServerUrl: string,
    nextToken: string
  ) => Promise<void>;
  onFlushOfflineIdeas: () => Promise<number>;
}

export const ConnectionModal: React.FC<ConnectionModalProps> = ({
  open,
  onClose,
  mode,
  serverUrl,
  savedToken,
  offlineCount,
  isNativeApp,
  onApplyConnection,
  onFlushOfflineIdeas,
}) => {
  const [selectedMode, setSelectedMode] = useState<RuntimeConnectionMode>(mode);
  const [urlInput, setUrlInput] = useState(serverUrl);
  const [tokenInput, setTokenInput] = useState(savedToken);
  const [testing, setTesting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [probeOk, setProbeOk] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedMode(mode === 'same-origin' && !isNativeApp ? 'same-origin' : mode);
    setUrlInput(serverUrl);
    setTokenInput(savedToken);
    setProbeMessage(null);
    setProbeOk(false);
  }, [open, mode, serverUrl, savedToken, isNativeApp]);

  if (!open) return null;

  const handleTest = async () => {
    setTesting(true);
    setProbeMessage(null);
    try {
      const res = await testRemoteServerHealth(urlInput);
      setProbeOk(true);
      setProbeMessage(
        `连通成功（${res.latencyMs}ms）：${res.vaultName} · v${res.version} · ${
          res.mode === 'server' ? '团队服务器模式' : '本地桌面模式'
        }`
      );
    } catch (err) {
      setProbeOk(false);
      setProbeMessage(err instanceof Error ? err.message : '连接失败');
    } finally {
      setTesting(false);
    }
  };

  const handleApply = async () => {
    setApplying(true);
    setProbeMessage(null);
    try {
      await onApplyConnection(selectedMode, urlInput, tokenInput);
      onClose();
    } catch (err) {
      setProbeOk(false);
      setProbeMessage(err instanceof Error ? err.message : '切换模式失败');
    } finally {
      setApplying(false);
    }
  };

  const handleFlush = async () => {
    setFlushing(true);
    try {
      const n = await onFlushOfflineIdeas();
      setProbeOk(true);
      setProbeMessage(n > 0 ? `已同步 ${n} 条离线随手一记到服务器` : '暂无可上传的离线记录');
    } catch (err) {
      setProbeOk(false);
      setProbeMessage(err instanceof Error ? err.message : '同步离线记录失败');
    } finally {
      setFlushing(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Wifi size={18} />
            端到端运行模式与服务器连接
          </h3>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p className="muted-text" style={{ margin: 0, fontSize: 13 }}>
            {isNativeApp
              ? '无需在同一 Wi-Fi 下也可随时使用：既可手机独立本地写作并直连坚果云 / WebDAV 自动同步，也可在连上家里的电脑或团队服务器后实时协同。'
              : '可直接使用当前电脑服务，或切换到远程 MarkLoom 服务器 / 独立离线缓存模式。'}
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            <button
              type="button"
              onClick={() => setSelectedMode('standalone')}
              style={{
                textAlign: 'left',
                padding: 12,
                borderRadius: 10,
                border: selectedMode === 'standalone' ? '2px solid var(--accent)' : '1px solid var(--border)',
                background: selectedMode === 'standalone' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                <Smartphone size={15} />
                <span>独立本地 + 云盘直连</span>
              </div>
              <div className="muted-text" style={{ fontSize: 12, lineHeight: 1.45 }}>
                不依赖电脑或服务器，数据存手机本地；配置坚果云 / WebDAV 后保存即自动双向同步。
              </div>
            </button>

            <button
              type="button"
              onClick={() => setSelectedMode('remote-server')}
              style={{
                textAlign: 'left',
                padding: 12,
                borderRadius: 10,
                border: selectedMode === 'remote-server' ? '2px solid var(--accent)' : '1px solid var(--border)',
                background: selectedMode === 'remote-server' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                <Laptop size={15} />
                <span>连接电脑 / 团队服务器</span>
              </div>
              <div className="muted-text" style={{ fontSize: 12, lineHeight: 1.45 }}>
                输入桌面端局域网地址或公网服务器地址，直接访问多项目工作区、审阅 Agent 提案。
              </div>
            </button>

            {!isNativeApp && (
              <button
                type="button"
                onClick={() => setSelectedMode('same-origin')}
                style={{
                  textAlign: 'left',
                  padding: 12,
                  borderRadius: 10,
                  border: selectedMode === 'same-origin' ? '2px solid var(--accent)' : '1px solid var(--border)',
                  background: selectedMode === 'same-origin' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                  <Cloud size={15} />
                  <span>当前主机直连</span>
                </div>
                <div className="muted-text" style={{ fontSize: 12, lineHeight: 1.45 }}>
                  连接打开当前网页的 MarkLoom 服务（默认推荐）。
                </div>
              </button>
            )}
          </div>

          {selectedMode === 'remote-server' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
              <div className="form-group" style={{ marginBottom: 6 }}>
                <label>电脑或服务器地址</label>
                <input
                  className="form-input"
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="例如 http://192.168.1.100:3456 或 https://notes.example.com"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 6 }}>
                <label>访问令牌（可选，服务端设置密码或 Token 时填写）</label>
                <input
                  className="form-input"
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="留空则使用账号密码登录或无鉴权直连"
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={handleTest}
                  disabled={testing || !urlInput.trim()}
                >
                  {testing ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
                  <span>测试服务器连通性</span>
                </button>
              </div>
            </div>
          )}

          {offlineCount > 0 && selectedMode !== 'standalone' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 12px',
                borderRadius: 8,
                background: 'var(--bg-muted)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <span style={{ fontSize: 13 }}>当前有 {offlineCount} 条断网期间保存的「随手一记」待上传</span>
              <button type="button" className="btn" onClick={handleFlush} disabled={flushing}>
                {flushing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                <span>立即补传</span>
              </button>
            </div>
          )}

          {probeMessage && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                fontSize: 13,
                background: probeOk ? 'var(--success-soft)' : 'var(--danger-soft)',
                color: probeOk ? 'var(--success)' : 'var(--danger)',
              }}
            >
              {probeMessage}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleApply}
            disabled={applying || (selectedMode === 'remote-server' && !urlInput.trim())}
          >
            {applying ? <Loader2 size={14} className="spin" /> : null}
            <span>保存并应用</span>
          </button>
        </div>
      </div>
    </div>
  );
};
