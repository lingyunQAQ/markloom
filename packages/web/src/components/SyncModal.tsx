import React, { useEffect, useState } from 'react';
import { Cloud, QrCode, RefreshCw, ShieldCheck, X } from 'lucide-react';
import QRCode from 'qrcode';
import { api } from '../api';
import type {
  MaskedSyncConfig,
  SyncProviderKind,
  SyncReport,
  SyncStatusInfo,
} from '../types';

interface SyncModalProps {
  open: boolean;
  workspaceId: string;
  workspaceName: string;
  serverMode?: boolean;
  standaloneMode?: boolean;
  syncStatus?: SyncStatusInfo | null;
  onClose: () => void;
  onSyncCompleted: () => Promise<void>;
  onConfigUpdated?: (cfg: MaskedSyncConfig) => void;
}

export const SyncModal: React.FC<SyncModalProps> = ({
  open,
  workspaceId,
  workspaceName,
  serverMode,
  standaloneMode,
  syncStatus,
  onClose,
  onSyncCompleted,
  onConfigUpdated,
}) => {
  const [config, setConfig] = useState<MaskedSyncConfig | null>(null);
  const [provider, setProvider] = useState<SyncProviderKind>('jianguoyun');
  const [autoSyncOnSave, setAutoSyncOnSave] = useState(true);
  const [autoSyncIntervalSec, setAutoSyncIntervalSec] = useState(60);

  // 坚果云表单
  const [jgyEndpoint, setJgyEndpoint] = useState('https://dav.jianguoyun.com/dav/');
  const [jgyUser, setJgyUser] = useState('');
  const [jgyPass, setJgyPass] = useState('');
  const [jgyDir, setJgyDir] = useState('MarkLoom');

  // 通用 WebDAV 表单
  const [davEndpoint, setDavEndpoint] = useState('');
  const [davUser, setDavUser] = useState('');
  const [davPass, setDavPass] = useState('');
  const [davDir, setDavDir] = useState('MarkLoom');

  // 阿里云盘表单
  const [aliProxyUrl, setAliProxyUrl] = useState('');
  const [aliClientId, setAliClientId] = useState('');
  const [aliClientSecret, setAliClientSecret] = useState('');
  const [aliDir, setAliDir] = useState('MarkLoom');

  // 扫码状态
  const [qrImg, setQrImg] = useState('');
  const [qrSid, setQrSid] = useState('');
  const [qrStatusText, setQrStatusText] = useState('');

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);

  const loadConfig = async () => {
    const res = await api.getSyncConfig(workspaceId);
    const c = res.config;
    setConfig(c);
    setProvider(c.provider === 'none' ? 'jianguoyun' : c.provider);
    setAutoSyncOnSave(c.autoSyncOnSave ?? true);
    setAutoSyncIntervalSec(c.autoSyncIntervalSec ?? 60);
    setJgyEndpoint(c.jianguoyun.endpoint || 'https://dav.jianguoyun.com/dav/');
    setJgyUser(c.jianguoyun.username);
    setJgyDir(c.jianguoyun.remoteDir || 'MarkLoom');

    setDavEndpoint(c.webdav.endpoint);
    setDavUser(c.webdav.username);
    setDavDir(c.webdav.remoteDir || 'MarkLoom');

    setAliProxyUrl(c.aliyunpan.oauthProxyUrl);
    setAliClientId(c.aliyunpan.clientId);
    setAliDir(c.aliyunpan.remoteDir || 'MarkLoom');
  };

  useEffect(() => {
    if (open) {
      setStatusMsg(null);
      setQrImg('');
      setQrSid('');
      setQrStatusText('');
      loadConfig().catch((e) => setStatusMsg({ ok: false, text: String(e) }));
    }
  }, [open, workspaceId]);

  // 阿里云盘二维码轮询
  useEffect(() => {
    if (!open || !qrSid) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await api.aliyunPollQr(qrSid, workspaceId);
        if (cancelled) return;
        if (res.status === 'WaitLogin') {
          setQrStatusText('请使用阿里云盘 App 扫码...');
        } else if (res.status === 'ScanSuccess') {
          setQrStatusText('已扫码，请在手机上点击确认授权...');
        } else if (res.status === 'LoginSuccess' && res.authCode) {
          clearInterval(timer);
          setQrStatusText('授权成功，正在换取令牌...');
          const exchanged = await api.aliyunExchange(res.authCode, workspaceId);
          setConfig(exchanged.config);
          setQrSid('');
          setQrImg('');
          setStatusMsg({ ok: true, text: '阿里云盘扫码授权成功！' });
        } else if (res.status === 'QRCodeExpired') {
          clearInterval(timer);
          setQrSid('');
          setQrStatusText('二维码已过期，请重新生成');
        }
      } catch (err) {
        clearInterval(timer);
        setQrStatusText(err instanceof Error ? err.message : String(err));
      }
    }, 2000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, qrSid]);

  if (!open) return null;

  const handleSave = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const saved = await api.saveSyncConfig({
        provider,
        autoSyncOnSave,
        autoSyncIntervalSec,
        jianguoyun: {
          endpoint: jgyEndpoint,
          username: jgyUser,
          password: jgyPass,
          remoteDir: jgyDir,
        },
        webdav: {
          endpoint: davEndpoint,
          username: davUser,
          password: davPass,
          remoteDir: davDir,
        },
        aliyunpan: {
          oauthProxyUrl: aliProxyUrl,
          clientId: aliClientId,
          clientSecret: aliClientSecret,
          remoteDir: aliDir,
        },
      }, workspaceId);
      setConfig(saved.config);
      onConfigUpdated?.(saved.config);
      setJgyPass('');
      setDavPass('');
      setAliClientSecret('');
      setStatusMsg({
        ok: true,
        text: standaloneMode
          ? '同步配置已保存（含自动同步策略）'
          : '配置已安全保存到本地 .markloom/sync-config.local.json',
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    await handleSave();
    setBusy(true);
    try {
      const res = await api.testSync(workspaceId);
      setStatusMsg({ ok: res.ok, text: res.message });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleRunSync = async () => {
    await handleSave();
    setBusy(true);
    setReport(null);
    try {
      const res = await api.runSync(workspaceId);
      setReport(res.report);
      setStatusMsg({
        ok: res.report.errors.length === 0,
        text: `同步完成：上传 ${res.report.uploaded.length}，下载 ${res.report.downloaded.length}，冲突 ${res.report.conflicts.length}`,
      });
      await onSyncCompleted();
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleStartQr = async () => {
    await handleSave();
    setBusy(true);
    try {
      const qr = await api.aliyunQrCode(workspaceId);
      const dataUrl = await QRCode.toDataURL(qr.qrCodeUrl, { width: 196, margin: 1 });
      setQrImg(dataUrl);
      setQrSid(qr.sid);
      setQrStatusText('请使用阿里云盘 App 扫码授权');
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Cloud size={18} />
            多云增量同步（{workspaceName}）
          </h3>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {serverMode && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--bg-subtle)',
              border: '1px solid var(--border-subtle)',
              fontSize: 12.5,
              color: 'var(--text-muted)',
              marginBottom: 14,
            }}
          >
            当前处于<strong>服务器协同模式</strong>，团队文档已直接在服务端集中保存，无需配置网盘即可多端共享；如需要异地备份，仍可为该项目单独挂载云盘。
          </div>
        )}

        {standaloneMode && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--bg-muted)',
              border: '1px solid var(--border-subtle)',
              fontSize: 12.5,
              color: 'var(--text-muted)',
              marginBottom: 14,
            }}
          >
            当前处于<strong>手机独立直连模式</strong>，即使电脑未开机也能直接通过 <strong>坚果云 WebDAV / 通用 WebDAV</strong> 与所有设备双向自动同步（阿里云盘 OpenAPI 需连接桌面或团队端使用）。
          </div>
        )}

        <div className="provider-grid">
          <button
            type="button"
            className={`provider-card ${provider === 'jianguoyun' ? 'active' : ''}`}
            onClick={() => setProvider('jianguoyun')}
          >
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>坚果云 WebDAV</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-soft)', marginTop: 3 }}>
              国内最稳免服务器，填应用密码即用
            </div>
          </button>
          <button
            type="button"
            className={`provider-card ${provider === 'aliyunpan' ? 'active' : ''}`}
            onClick={() => setProvider('aliyunpan')}
          >
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>阿里云盘 OpenAPI</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-soft)', marginTop: 3 }}>
              扫码登录 + Manifest 索引防限流
            </div>
          </button>
          <button
            type="button"
            className={`provider-card ${provider === 'webdav' ? 'active' : ''}`}
            onClick={() => setProvider('webdav')}
          >
            <div style={{ fontWeight: 700, fontSize: 13.5 }}>通用 WebDAV</div>
            <div style={{ fontSize: 11.5, color: 'var(--text-soft)', marginTop: 3 }}>
              NAS / AList / OpenList / Nextcloud
            </div>
          </button>
        </div>

        {provider === 'jianguoyun' && (
          <div>
            <div className="form-group">
              <label>坚果云 WebDAV 地址</label>
              <input className="form-input" value={jgyEndpoint} onChange={(e) => setJgyEndpoint(e.target.value)} />
            </div>
            <div className="form-group">
              <label>坚果云账号（邮箱）</label>
              <input
                className="form-input"
                placeholder="name@example.com"
                value={jgyUser}
                onChange={(e) => setJgyUser(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>第三方应用密码（非登录密码）</label>
              <input
                className="form-input"
                type="password"
                placeholder={config?.jianguoyun.hasPassword ? '已保存应用密码（留空保持不变）' : '在坚果云安全设置中生成'}
                value={jgyPass}
                onChange={(e) => setJgyPass(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>云端同步目录</label>
              <input className="form-input" value={jgyDir} onChange={(e) => setJgyDir(e.target.value)} />
            </div>
          </div>
        )}

        {provider === 'webdav' && (
          <div>
            <div className="form-group">
              <label>WebDAV 服务地址</label>
              <input
                className="form-input"
                placeholder="https://your-nas.example/dav/"
                value={davEndpoint}
                onChange={(e) => setDavEndpoint(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>用户名</label>
              <input className="form-input" value={davUser} onChange={(e) => setDavUser(e.target.value)} />
            </div>
            <div className="form-group">
              <label>密码</label>
              <input
                className="form-input"
                type="password"
                placeholder={config?.webdav.hasPassword ? '已保存密码（留空保持不变）' : '输入密码'}
                value={davPass}
                onChange={(e) => setDavPass(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>远端目录</label>
              <input className="form-input" value={davDir} onChange={(e) => setDavDir(e.target.value)} />
            </div>
          </div>
        )}

        {provider === 'aliyunpan' && (
          <div>
            <div className="form-group">
              <label>OAuth 扫码中转地址（推荐自部署 Cloudflare Worker）</label>
              <input
                className="form-input"
                placeholder="https://your-worker.workers.dev（留空则需填下方 ClientID/Secret）"
                value={aliProxyUrl}
                onChange={(e) => setAliProxyUrl(e.target.value)}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="form-group">
                <label>自填 ClientID（可选）</label>
                <input className="form-input" value={aliClientId} onChange={(e) => setAliClientId(e.target.value)} />
              </div>
              <div className="form-group">
                <label>自填 ClientSecret（可选）</label>
                <input
                  className="form-input"
                  type="password"
                  placeholder={config?.aliyunpan.hasClientSecret ? '已保存（留空不变）' : ''}
                  value={aliClientSecret}
                  onChange={(e) => setAliClientSecret(e.target.value)}
                />
              </div>
            </div>
            <div className="form-group">
              <label>云盘目标目录</label>
              <input className="form-input" value={aliDir} onChange={(e) => setAliDir(e.target.value)} />
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: 'var(--bg-muted)',
                marginBottom: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  授权状态：{config?.aliyunpan.hasAccessToken ? '已授权 Token 有效' : '未授权'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-soft)' }}>
                  {qrStatusText || '支持阿里云盘 App 扫码授权，Token 仅存本地'}
                </div>
              </div>
              <button type="button" className="btn" onClick={handleStartQr} disabled={busy}>
                <QrCode size={15} />
                获取扫码二维码
              </button>
            </div>

            {qrImg && (
              <div style={{ textAlign: 'center', marginBottom: 12 }}>
                <img src={qrImg} alt="阿里云盘扫码登录" style={{ borderRadius: 10, border: '1px solid var(--border-subtle)' }} />
              </div>
            )}
          </div>
        )}

        <div
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            background: 'var(--bg-muted)',
            border: '1px solid var(--border-subtle)',
            marginBottom: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600 }}>自动同步策略</div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoSyncOnSave}
              onChange={(e) => setAutoSyncOnSave(e.target.checked)}
            />
            <span>保存、移动、删除或认领灵感后自动触发增量同步（防抖 2 秒）</span>
          </label>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 12.5 }}>
            <span>定时后台拉取云端更新</span>
            <select
              className="form-input"
              style={{ width: 'auto', minWidth: 140, padding: '4px 8px' }}
              value={autoSyncIntervalSec}
              onChange={(e) => setAutoSyncIntervalSec(Number(e.target.value))}
            >
              <option value={0}>关闭定时拉取</option>
              <option value={30}>每 30 秒</option>
              <option value={60}>每 1 分钟（推荐）</option>
              <option value={300}>每 5 分钟</option>
            </select>
          </div>
          {syncStatus && (syncStatus.syncing || syncStatus.lastSyncAt || syncStatus.lastError) && (
            <div style={{ fontSize: 12, color: syncStatus.lastError ? 'var(--danger)' : 'var(--text-soft)' }}>
              {syncStatus.syncing
                ? '状态：正在同步...'
                : syncStatus.lastError
                  ? `上次失败：${syncStatus.lastError}`
                  : `最近自动/手动同步：${syncStatus.lastSyncAt ? new Date(syncStatus.lastSyncAt).toLocaleTimeString('zh-CN') : ''} · ${syncStatus.lastSummary ?? '完成'}`}
            </div>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: 'var(--text-soft)',
            marginBottom: 12,
          }}
        >
          <ShieldCheck size={14} />
          <span>
            {standaloneMode
              ? '同步凭证与云端 Manifest 索引仅保存在本机应用安全沙箱内。'
              : '所有凭证仅保存在本地 .markloom/sync-config.local.json，同步引擎会强制忽略该目录。'}
          </span>
        </div>

        {statusMsg && (
          <div
            style={{
              padding: '9px 12px',
              borderRadius: 8,
              marginBottom: 12,
              fontSize: 13,
              background: statusMsg.ok ? 'var(--success-soft)' : 'var(--danger-soft)',
              color: statusMsg.ok ? 'var(--success)' : 'var(--danger)',
            }}
          >
            {statusMsg.text}
          </div>
        )}

        {report && (
          <div style={{ fontSize: 12.5, padding: 10, borderRadius: 8, background: 'var(--bg-muted)', marginBottom: 12 }}>
            <div>上传：{report.uploaded.join(', ') || '无'}</div>
            <div>下载：{report.downloaded.join(', ') || '无'}</div>
            <div>删除（本地/远端）：{report.deletedLocal.length} / {report.deletedRemote.length}</div>
            {report.conflicts.length > 0 && (
              <div style={{ color: 'var(--warn)', marginTop: 4 }}>
                冲突保留副本：{report.conflicts.map((c) => c.conflictCopyPath).join(', ')}
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={handleSave} disabled={busy}>
            保存配置
          </button>
          <button type="button" className="btn" onClick={handleTest} disabled={busy}>
            测试连接
          </button>
          <button type="button" className="btn btn-primary" onClick={handleRunSync} disabled={busy}>
            <RefreshCw size={14} />
            立即同步
          </button>
        </div>
      </div>
    </div>
  );
};
