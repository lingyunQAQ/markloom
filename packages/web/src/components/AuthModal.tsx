import React, { useEffect, useState } from 'react';
import { KeyRound, UserPlus, Users, X } from 'lucide-react';
import { api, setSavedToken } from '../api';
import type { PublicUser } from '../types';

interface AuthModalProps {
  open: boolean;
  needsSetup: boolean;
  currentUser: PublicUser | null;
  onClose?: () => void;
  onAuthenticated: (user: PublicUser) => Promise<void>;
  onToast: (msg: string) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  needsSetup,
  currentUser,
  onClose,
  onAuthenticated,
  onToast,
}) => {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // 管理员用户管理列表
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPass, setNewPass] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    if (currentUser?.isAdmin) {
      api
        .listUsers()
        .then((res) => setUsers(res.users))
        .catch(() => {});
    }
  }, [open, currentUser]);

  if (!open) return null;

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg('');
    try {
      const res = needsSetup
        ? await api.setupAdmin({ username, displayName, password })
        : await api.login({ username, password });
      setSavedToken(res.token);
      setPassword('');
      await onAuthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.createUser({
        username: newUsername,
        displayName: newDisplay || newUsername,
        password: newPass,
      });
      setUsers((prev) => [...prev, res.user]);
      setNewUsername('');
      setNewDisplay('');
      setNewPass('');
      onToast(`已创建协作账号：${res.user.username}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // 已登录管理员查看/管理团队成员模式
  if (currentUser) {
    return (
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Users size={18} />
              服务器团队账号管理
            </h3>
            {onClose && (
              <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
                <X size={16} />
              </button>
            )}
          </div>

          <p style={{ fontSize: 13, color: 'var(--text-soft)', marginTop: 0 }}>
            当前登录：<strong>{currentUser.displayName}</strong>（<code>@{currentUser.username}</code>
            {currentUser.isAdmin ? ' · 管理员' : ''}）
          </p>

          {currentUser.isAdmin && (
            <form onSubmit={handleCreateMember} style={{ marginBottom: 16 }}>
              <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <UserPlus size={14} />
                为朋友创建协作账号
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                <input
                  className="form-input"
                  placeholder="登录用户名（英文/数字）"
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                />
                <input
                  className="form-input"
                  placeholder="显示昵称（如：阿明）"
                  value={newDisplay}
                  onChange={(e) => setNewDisplay(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="form-input"
                  type="password"
                  placeholder="初始密码（至少 6 位）"
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  创建
                </button>
              </div>
            </form>
          )}

          {errorMsg && (
            <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 10 }}>{errorMsg}</div>
          )}

          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-soft)', marginBottom: 6 }}>
            已有账号 ({users.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {users.map((u) => (
              <div
                key={u.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border-subtle)',
                  fontSize: 13,
                  display: 'flex',
                  justifyContent: 'space-between',
                }}
              >
                <span>
                  <strong>{u.displayName}</strong> <code>@{u.username}</code>
                </span>
                {u.isAdmin && <span className="pill-badge">管理员</span>}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: 420 }}>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <KeyRound size={18} />
          {needsSetup ? '初始化 MarkLoom 服务器管理员' : '登录 MarkLoom 协同工作台'}
        </h3>
        <p style={{ fontSize: 13, color: 'var(--text-soft)' }}>
          {needsSetup
            ? '当前服务器模式尚未创建账号，请设置第一个管理员账号。后续可在工作台内邀请朋友加入协作。'
            : '请输入你的账号密码以访问共享项目开发文档与全局灵感池。'}
        </p>

        <form onSubmit={handleAuthSubmit}>
          <div className="form-group">
            <label>用户名</label>
            <input
              className="form-input"
              placeholder="例如：lingyun"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          {needsSetup && (
            <div className="form-group">
              <label>显示昵称（将展示在提交图与文档历史中）</label>
              <input
                className="form-input"
                placeholder="例如：LingYun"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
          )}
          <div className="form-group">
            <label>密码（至少 6 位）</label>
            <input
              className="form-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {errorMsg && (
            <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 12 }}>{errorMsg}</div>
          )}

          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
            {busy ? '处理中...' : needsSetup ? '创建管理员并进入' : '登录'}
          </button>
        </form>
      </div>
    </div>
  );
};
