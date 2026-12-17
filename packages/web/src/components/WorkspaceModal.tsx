import React, { useEffect, useState } from 'react';
import { FolderPlus, Settings2, Shield, Users, X } from 'lucide-react';
import { api } from '../api';
import type {
  AgentWritePolicy,
  PublicUser,
  ServerDeployMode,
  WorkspaceMember,
  WorkspaceRole,
  WorkspaceSummary,
} from '../types';

interface WorkspaceModalProps {
  open: boolean;
  onClose: () => void;
  mode: ServerDeployMode;
  isSingleVaultMode: boolean;
  allowExternalPaths: boolean;
  activeWorkspace: WorkspaceSummary | null;
  onUpdated: (switchToId?: string) => Promise<void>;
  onToast: (msg: string) => void;
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  open,
  onClose,
  mode,
  isSingleVaultMode,
  allowExternalPaths,
  activeWorkspace,
  onUpdated,
  onToast,
}) => {
  const [tab, setTab] = useState<'settings' | 'create'>('settings');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [agentPolicy, setAgentPolicy] = useState<AgentWritePolicy>('auto_commit');
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [allUsers, setAllUsers] = useState<PublicUser[]>([]);
  const [addUsername, setAddUsername] = useState('');
  const [addRole, setAddRole] = useState<WorkspaceRole>('editor');

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newExtPath, setNewExtPath] = useState('');
  const [newPolicy, setNewPolicy] = useState<AgentWritePolicy>('auto_commit');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab('settings');
    if (activeWorkspace) {
      setName(activeWorkspace.name);
      setDescription(activeWorkspace.description);
      setAgentPolicy(activeWorkspace.agentPolicy);
      setMembers(activeWorkspace.members ?? []);
    }
    if (mode === 'server') {
      api
        .listUsers()
        .then((res) => setAllUsers(res.users))
        .catch(() => setAllUsers([]));
    }
  }, [open, activeWorkspace, mode]);

  if (!open) return null;

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setBusy(true);
    try {
      await api.updateWorkspace(activeWorkspace.id, {
        name,
        description,
        agentPolicy,
        members: mode === 'server' ? members : undefined,
      });
      await onUpdated();
      onToast('项目工作区设置已更新');
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    try {
      const res = await api.createWorkspace({
        name: newName.trim(),
        description: newDesc.trim(),
        externalPath: newExtPath.trim() || undefined,
        agentPolicy: newPolicy,
      });
      setNewName('');
      setNewDesc('');
      setNewExtPath('');
      await onUpdated(res.workspace.id);
      onToast(`已创建项目工作区：${res.workspace.name}`);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddMember = () => {
    const clean = addUsername.trim();
    if (!clean) return;
    const hit = allUsers.find((u) => u.username.toLowerCase() === clean.toLowerCase());
    if (!hit) {
      onToast(`未找到用户账号：${clean}，请先在账号管理中为朋友创建账号`);
      return;
    }
    setMembers((prev) => {
      const rest = prev.filter((m) => m.userId !== hit.id);
      return [...rest, { userId: hit.id, username: hit.username, role: addRole }];
    });
    setAddUsername('');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Settings2 size={18} />
            项目工作区管理与协作策略
          </h3>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="mode-tabs" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className={`mode-tab ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            当前项目配置
          </button>
          <button
            type="button"
            className={`mode-tab ${tab === 'create' ? 'active' : ''}`}
            onClick={() => setTab('create')}
          >
            <FolderPlus size={13} />
            新建项目工作区
          </button>
        </div>

        {tab === 'settings' && activeWorkspace && (
          <form onSubmit={handleSaveSettings}>
            <div className="form-group">
              <label>项目名称</label>
              <input className="form-input" value={name} onChange={(e) => setName(e.target.value)} />
            </div>

            <div className="form-group">
              <label>项目简介</label>
              <input
                className="form-input"
                placeholder="例如：移动端重构规划文档"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label>本地目录路径</label>
              <input className="form-input" value={activeWorkspace.rootDir} readOnly />
            </div>

            <div className="form-group">
              <label>AI Agent 写入策略</label>
              <div className="policy-grid">
                <button
                  type="button"
                  className={`provider-card ${agentPolicy === 'auto_commit' ? 'active' : ''}`}
                  onClick={() => setAgentPolicy('auto_commit')}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>放手直写 · 自动提交（推荐）</div>
                  <div style={{ fontSize: 12, color: 'var(--text-soft)', marginTop: 3 }}>
                    多个 Agent 直接写入磁盘并在提交图记录每条修改，不合适随时一键回滚。
                  </div>
                </button>
                <button
                  type="button"
                  className={`provider-card ${agentPolicy === 'review' ? 'active' : ''}`}
                  onClick={() => setAgentPolicy('review')}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>PR 审阅保护</div>
                  <div style={{ fontSize: 12, color: 'var(--text-soft)', marginTop: 3 }}>
                    Agent 改动先进入审阅台生成 Diff 提案，人类确认批准后才落盘。
                  </div>
                </button>
              </div>
            </div>

            {mode === 'server' && (
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Users size={14} />
                  服务器协作权限成员
                </label>

                <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <input
                    className="form-input"
                    style={{ flex: 1, minWidth: 150 }}
                    list="markloom-users-datalist"
                    placeholder="输入朋友用户名"
                    value={addUsername}
                    onChange={(e) => setAddUsername(e.target.value)}
                  />
                  <datalist id="markloom-users-datalist">
                    {allUsers.map((u) => (
                      <option key={u.id} value={u.username}>
                        {u.displayName}
                      </option>
                    ))}
                  </datalist>
                  <select
                    className="form-input"
                    style={{ width: 120 }}
                    value={addRole}
                    onChange={(e) => setAddRole(e.target.value as WorkspaceRole)}
                  >
                    <option value="editor">可编辑</option>
                    <option value="viewer">仅查看</option>
                    <option value="owner">所有者</option>
                  </select>
                  <button type="button" className="btn" onClick={handleAddMember}>
                    添加成员
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {members.map((m) => (
                    <div
                      key={m.userId}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '7px 10px',
                        borderRadius: 8,
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-subtle)',
                        fontSize: 13,
                      }}
                    >
                      <span>
                        <strong>{m.username}</strong> · <code>{m.role}</code>
                      </span>
                      <button
                        type="button"
                        className="link-btn link-btn-muted"
                        onClick={() => setMembers((prev) => prev.filter((item) => item.userId !== m.userId))}
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={onClose}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '保存中...' : '保存设置'}
              </button>
            </div>
          </form>
        )}

        {tab === 'create' && (
          <form onSubmit={handleCreate}>
            {isSingleVaultMode && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--warn-bg)',
                  border: '1px solid var(--warn-border)',
                  color: 'var(--text)',
                  fontSize: 12.5,
                  marginBottom: 14,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                }}
              >
                <Shield size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  当前使用单库模式（<code>--vault</code>）启动。如需管理多个隔离的项目工作区，请使用{' '}
                  <code>markloom serve --workspaces ./projects</code> 启动。
                </span>
              </div>
            )}

            <div className="form-group">
              <label>新项目名称</label>
              <input
                className="form-input"
                placeholder="例如：markloom-mobile-app"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                disabled={isSingleVaultMode}
              />
            </div>

            <div className="form-group">
              <label>简介（可选）</label>
              <input
                className="form-input"
                placeholder="该项目的开发文档与规划说明"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                disabled={isSingleVaultMode}
              />
            </div>

            {allowExternalPaths && !isSingleVaultMode && (
              <div className="form-group">
                <label>挂载本地已有目录（可选，留空则在工作区根目录下新建）</label>
                <input
                  className="form-input"
                  placeholder="例如：D:\Code\my-app\docs"
                  value={newExtPath}
                  onChange={(e) => setNewExtPath(e.target.value)}
                />
              </div>
            )}

            <div className="form-group">
              <label>默认 Agent 写入策略</label>
              <select
                className="form-input"
                value={newPolicy}
                onChange={(e) => setNewPolicy(e.target.value as AgentWritePolicy)}
                disabled={isSingleVaultMode}
              >
                <option value="auto_commit">放手直写 · 自动提交（随时可回滚）</option>
                <option value="review">PR 审阅保护（人工确认再落盘）</option>
              </select>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={onClose}>
                取消
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || isSingleVaultMode || !newName.trim()}
              >
                {busy ? '创建中...' : '创建并切换过去'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
