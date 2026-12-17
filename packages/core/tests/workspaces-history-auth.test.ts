import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AuthManager,
  GlobalInboxStore,
  HistoryStore,
  WorkspaceManager,
} from '../src/index.js';

describe('Workspaces, HistoryStore, GlobalInbox & AuthManager', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-v3-core-'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('isolates multiple project workspaces and blocks external paths in server mode', async () => {
    const wsRoot = path.join(tmpRoot, 'projects');
    const localMgr = new WorkspaceManager({ workspacesRoot: wsRoot, allowExternalPaths: true });
    await localMgr.init();

    const alpha = await localMgr.createWorkspace({ name: 'Alpha Project', agentPolicy: 'auto_commit' });
    const beta = await localMgr.createWorkspace({ name: 'Beta Project', agentPolicy: 'review' });

    const svcA = localMgr.getWorkspaceServices(alpha.id);
    const svcB = localMgr.getWorkspaceServices(beta.id);
    await svcA.vault.writeNote('arch.md', '# Alpha 架构\n');
    await svcB.vault.writeNote('plan.md', '# Beta 规划\n');

    expect((await svcA.vault.listNotes()).map((n) => n.path)).toContain('arch.md');
    expect((await svcA.vault.listNotes()).map((n) => n.path)).not.toContain('plan.md');
    expect((await svcB.vault.listNotes()).map((n) => n.path)).toContain('plan.md');

    const serverMgr = new WorkspaceManager({ workspacesRoot: wsRoot, allowExternalPaths: false });
    await serverMgr.init();
    await expect(
      serverMgr.createWorkspace({ name: 'Evil', externalPath: os.tmpdir() })
    ).rejects.toThrow(/禁止挂载/);
  });

  it('handles concurrent multi-agent commits linearly, supports rollback & archives external disk edits', async () => {
    const projectDir = path.join(tmpRoot, 'proj-history');
    await fs.mkdir(projectDir, { recursive: true });
    const history = new HistoryStore(projectDir);
    await history.ensureBaseline();

    // 并发 5 个 Agent 提交同一工作区，串行锁必须确保线性链不断裂
    const commits = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        history.runExclusive(async (tx) => {
          const targetFile = path.join(projectDir, `agent-${i}.md`);
          const content = `# 文档 ${i}\n\n由 Agent-${i} 写入\n`;
          await fs.writeFile(targetFile, content, 'utf-8');
          return tx.recordFileChanges({
            changes: [{ path: `agent-${i}.md`, beforeContent: null, afterContent: content }],
            message: `Agent-${i} 撰写文档`,
            author: { id: `agent-${i}`, name: `Agent-${i}`, type: 'agent' },
            source: 'mcp',
          });
        })
      )
    );

    expect(commits.every(Boolean)).toBe(true);
    const list = await history.listCommits({ limit: 20 });
    expect(list).toHaveLength(5);

    // 验证严格 parentId 线性串接
    for (let i = 0; i < list.length - 1; i++) {
      expect(list[i].parentId).toBe(list[i + 1].id);
    }

    // 回滚第 3 个 Agent 的提交（应从磁盘删除 agent-3.md 并生成一条 rollback 提交）
    const targetCommit = list.find((c) => c.author.name === 'Agent-3')!;
    const rollback = await history.rollbackCommit(targetCommit.id, {
      mode: 'before',
      actor: { id: 'user-1', name: 'LingYun', type: 'human' },
    });
    expect(rollback.source).toBe('rollback');
    await expect(fs.access(path.join(projectDir, 'agent-3.md'))).rejects.toThrow();

    // 外部工具直接修改磁盘文件 -> 扫描外部改动 -> 一键归档上链
    await fs.writeFile(path.join(projectDir, 'agent-1.md'), '# 文档 1\n\n外部脚本追加了一行\n', 'utf-8');
    await fs.writeFile(path.join(projectDir, 'external-new.md'), '# 外部新建文档\n', 'utf-8');

    const externalItems = await history.scanExternalChanges();
    expect(externalItems.map((e) => e.path)).toEqual(['agent-1.md', 'external-new.md']);

    const archived = await history.archiveExternalChanges({
      actor: { id: 'cursor-cli', name: 'Cursor-CLI', type: 'agent' },
    });
    expect(archived).not.toBeNull();
    expect(archived!.changes).toHaveLength(2);
    expect(await history.scanExternalChanges()).toEqual([]);

    const detail = await history.getCommitDetail(archived!.id);
    expect(detail?.fileDiffs[0].diff.addedCount).toBeGreaterThan(0);
  });

  it('supports global zero-friction inbox (capture -> claim / delete) & secure user auth', async () => {
    const hubDir = path.join(tmpRoot, '.markloom-hub');
    const inbox = new GlobalInboxStore(hubDir);

    const idea1 = await inbox.addIdea({
      content: '设计离线移动端的同步队列',
      author: { id: 'u1', name: 'LingYun', type: 'human' },
      source: 'mobile',
    });
    const idea2 = await inbox.addIdea({
      content: '废弃的测试想法',
      author: { id: 'u1', name: 'LingYun', type: 'human' },
      source: 'mobile',
    });

    expect((await inbox.listIdeas('open'))).toHaveLength(2);
    await inbox.markClaimed(idea1.id, {
      claimedBy: 'LingYun',
      workspaceId: 'app-v3',
      workspaceName: 'App V3',
      notePath: 'ideas/sync-queue.md',
    });
    expect((await inbox.listIdeas('open')).map((i) => i.id)).toEqual([idea2.id]);
    expect(await inbox.deleteIdea(idea2.id)).toBe(true);
    expect((await inbox.listIdeas('open'))).toHaveLength(0);

    const auth = new AuthManager(hubDir);
    expect(await auth.hasAnyUser()).toBe(false);
    const admin = await auth.setupAdmin({
      username: 'owner',
      displayName: '项目发起人',
      password: 'Password123!',
    });
    expect(admin.user.isAdmin).toBe(true);

    // 禁止重复 setupAdmin
    await expect(
      auth.setupAdmin({ username: 'hacker', password: 'Password123!' })
    ).rejects.toThrow();

    // 验证 token 与创建朋友账号
    const verified = await auth.verifyToken(admin.token);
    expect(verified?.username).toBe('owner');

    await auth.createUser({
      username: 'friend',
      displayName: '朋友阿明',
      password: 'FriendPass456!',
    });
    const friendLogin = await auth.login('friend', 'FriendPass456!');
    expect(friendLogin.user.isAdmin).toBe(false);
    await expect(auth.login('friend', 'wrong-pass')).rejects.toThrow();
  });
});
