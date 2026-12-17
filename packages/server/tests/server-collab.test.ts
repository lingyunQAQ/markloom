import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMarkLoomApp } from '../src/app.js';
import { createMarkLoomMcpServer } from '../src/mcp.js';

describe('MarkLoom Server Collaboration & Multi-Agent MCP', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-v3-srv-'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('supports server mode multi-user collaboration, 409 conflict detection, and global inbox claim/delete', async () => {
    const wsRoot = path.join(tmpRoot, 'server-workspaces');
    const app = createMarkLoomApp({
      mode: 'server',
      workspacesDir: wsRoot,
    });

    // 1. 初始健康检查需要 setup
    const h1 = await (await app.request('/api/health')).json();
    expect(h1.mode).toBe('server');
    expect(h1.needsSetup).toBe(true);

    // 2. 初始化管理员并创建第二个项目与朋友账号
    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', displayName: '你(Owner)', password: 'OwnerPass99' }),
    });
    expect(setupRes.status).toBe(201);
    const { token: ownerToken } = (await setupRes.json()) as { token: string };

    const friendCreate = await app.request('/api/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ username: 'friend', displayName: '朋友阿明', password: 'FriendPass99' }),
    });
    expect(friendCreate.status).toBe(201);
    const { user: friendUser } = (await friendCreate.json()) as { user: { id: string; username: string } };

    const wsCreate = await app.request('/api/workspaces', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ name: 'shared-api-spec', description: '共享接口规范' }),
    });
    expect(wsCreate.status).toBe(201);
    const { workspace: sharedWs } = (await wsCreate.json()) as { workspace: { id: string } };

    // 朋友登录前未授权该工作区应返回 403
    const friendLogin = await (
      await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'friend', password: 'FriendPass99' }),
      })
    ).json();
    const friendToken = friendLogin.token as string;

    const denied = await app.request(`/api/w/${sharedWs.id}/notes`, {
      headers: { Authorization: `Bearer ${friendToken}` },
    });
    expect(denied.status).toBe(403);

    // Owner 授权朋友成为 editor
    await app.request(`/api/workspaces/${sharedWs.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        members: [{ userId: friendUser.id, username: 'friend', role: 'editor' }],
      }),
    });

    // Owner 写入共享文档，朋友随后编辑同一基准版本并发生并发冲突 (409)
    await app.request(`/api/w/${sharedWs.id}/notes/content`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ path: 'spec.md', content: '# 接口规范 v1\n\n初始定义\n' }),
    });

    const readByFriend = await (
      await app.request(`/api/w/${sharedWs.id}/notes/content?path=spec.md`, {
        headers: { Authorization: `Bearer ${friendToken}` },
      })
    ).json();
    const staleHash = readByFriend.note.contentHash as string;

    // Owner 先一步提交 v2
    const ownerUpdate = await app.request(`/api/w/${sharedWs.id}/notes/content`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        path: 'spec.md',
        content: '# 接口规范 v2\n\nOwner 补充鉴权说明\n',
        expectedHash: staleHash,
      }),
    });
    expect(ownerUpdate.status).toBe(200);

    // 朋友用旧 expectedHash 保存应触发 409 Conflict
    const conflictRes = await app.request(`/api/w/${sharedWs.id}/notes/content`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${friendToken}`,
      },
      body: JSON.stringify({
        path: 'spec.md',
        content: '# 接口规范 v1.5\n\n朋友的改动\n',
        expectedHash: staleHash,
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = await conflictRes.json();
    expect(conflictBody.conflict).toBe(true);
    expect(conflictBody.latestContent).toContain('Owner 补充鉴权说明');

    // 全局随手一记：无需选项目直接丢入 2 条，一条认领立项到 sharedWs，一条删除
    const ideaA = await (
      await app.request('/api/inbox/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friendToken}` },
        body: JSON.stringify({ content: '加上速率限制中间件', source: 'mobile' }),
      })
    ).json();

    const ideaB = await (
      await app.request('/api/inbox/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${friendToken}` },
        body: JSON.stringify({ content: '无效灵感待删除', source: 'mobile' }),
      })
    ).json();

    const claimRes = await app.request(`/api/inbox/ideas/${ideaA.idea.id}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ workspaceId: sharedWs.id, mode: 'create_note', notePath: 'ideas/rate-limit.md' }),
    });
    expect(claimRes.status).toBe(200);
    const claimedBody = await claimRes.json();
    expect(claimedBody.notePath).toBe('ideas/rate-limit.md');

    await app.request(`/api/inbox/ideas/${ideaB.idea.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });

    const openIdeas = await (
      await app.request('/api/inbox/ideas?status=open', {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
    ).json();
    expect(openIdeas.ideas).toHaveLength(0);

    const historyRes = await (
      await app.request(`/api/w/${sharedWs.id}/history`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      })
    ).json();
    expect(historyRes.commits.some((c: { source: string }) => c.source === 'inbox_claim')).toBe(true);
  });

  it('supports multi-agent MCP workflow with policy switching (auto_commit vs review) and linear history', async () => {
    const wsRoot = path.join(tmpRoot, 'mcp-workspaces');
    await fs.mkdir(path.join(wsRoot, 'app-core'), { recursive: true });
    await fs.writeFile(path.join(wsRoot, 'app-core', 'overview.md'), '# 概览\n\n初始化\n', 'utf-8');

    const mcpServer = createMarkLoomMcpServer({
      workspacesDir: wsRoot,
      defaultAgentName: 'architect-agent',
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

    const wsList = await client.callTool({ name: 'list_workspaces', arguments: {} });
    const wsData = JSON.parse((wsList.content as Array<{ text: string }>)[0].text);
    expect(wsData.workspaces[0].id).toBe('app-core');

    // 默认策略为 auto_commit，两个 Agent 依次写入应直接落盘并记入提交链
    const w1 = await client.callTool({
      name: 'write_note',
      arguments: {
        workspace: 'app-core',
        targetPath: 'overview.md',
        operation: 'update',
        content: '# 概览\n\n架构师补充核心模块\n',
        agentName: 'architect-agent',
        reason: '补充系统架构模块',
      },
    });
    const w1Data = JSON.parse((w1.content as Array<{ text: string }>)[0].text);
    expect(w1Data.mode).toBe('auto_commit');
    expect(w1Data.commitId).toBeTruthy();

    const w2 = await client.callTool({
      name: 'write_note',
      arguments: {
        workspace: 'app-core',
        targetPath: 'backend.md',
        operation: 'create',
        content: '# 后端设计\n\nAPI 与存储分层\n',
        agentName: 'backend-agent',
        reason: '创建后端文档',
      },
    });
    const w2Data = JSON.parse((w2.content as Array<{ text: string }>)[0].text);
    expect(w2Data.mode).toBe('auto_commit');

    const hist = await client.callTool({
      name: 'list_history',
      arguments: { workspace: 'app-core' },
    });
    const histData = JSON.parse((hist.content as Array<{ text: string }>)[0].text);
    expect(histData.commits.map((c: { author: { name: string } }) => c.author.name)).toContain(
      'backend-agent'
    );
    expect(histData.commits.map((c: { author: { name: string } }) => c.author.name)).toContain(
      'architect-agent'
    );

    // 全局随手一记捕获与认领
    const cap = await client.callTool({
      name: 'capture_idea',
      arguments: { content: '记得补一份压测脚本', agentName: 'qa-agent' },
    });
    const capData = JSON.parse((cap.content as Array<{ text: string }>)[0].text);
    const claim = await client.callTool({
      name: 'claim_idea',
      arguments: {
        ideaId: capData.idea.id,
        workspace: 'app-core',
        mode: 'create_note',
        agentName: 'qa-agent',
      },
    });
    const claimData = JSON.parse((claim.content as Array<{ text: string }>)[0].text);
    expect(claimData.workspaceId).toBe('app-core');

    // 将工作区切换为 review 策略后，write_note 应转成待审提案而非直接写盘
    const app = createMarkLoomApp({ mode: 'local', workspacesDir: wsRoot });
    await app.request('/api/workspaces/app-core', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentPolicy: 'review' }),
    });

    // 重新连一个读取到最新磁盘配置的 MCP（或实际运行中 updateWorkspace 更新磁盘 workspace.json）
    const mcpServerReview = createMarkLoomMcpServer({ workspacesDir: wsRoot });
    const client2 = new Client({ name: 'test-client-2', version: '1.0.0' });
    const [ct2, st2] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServerReview.connect(st2), client2.connect(ct2)]);

    const w3 = await client2.callTool({
      name: 'write_note',
      arguments: {
        workspace: 'app-core',
        targetPath: 'backend.md',
        operation: 'update',
        content: '# 后端设计\n\n未审批改动\n',
        agentName: 'backend-agent',
        reason: '尝试在审阅模式下修改',
      },
    });
    const w3Data = JSON.parse((w3.content as Array<{ text: string }>)[0].text);
    expect(w3Data.mode).toBe('review');
    expect(w3Data.proposalId).toBeTruthy();

    await Promise.all([
      client.close(),
      mcpServer.close(),
      client2.close(),
      mcpServerReview.close(),
    ]);
  });

  it('paginates /api/inbox/ideas and /api/w/:wid/history via cursors', async () => {
    const wsRoot = path.join(tmpRoot, 'paging-workspaces');
    await fs.mkdir(path.join(wsRoot, 'demo-proj'), { recursive: true });
    const app = createMarkLoomApp({ mode: 'local', workspacesDir: wsRoot });

    for (let i = 1; i <= 5; i++) {
      await app.request('/api/inbox/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `灵感 ${i}`, source: 'mobile' }),
      });
      await app.request('/api/w/demo-proj/notes/content', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: `note-${i}.md`, content: `# 笔记 ${i}\n` }),
      });
    }

    const iPage1 = await (await app.request('/api/inbox/ideas?status=open&limit=2')).json();
    expect(iPage1.ideas).toHaveLength(2);
    expect(iPage1.totalOpen).toBe(5);
    expect(iPage1.hasMore).toBe(true);
    expect(iPage1.nextCursor).toBeTruthy();

    const iPage2 = await (
      await app.request(`/api/inbox/ideas?status=open&limit=2&cursor=${encodeURIComponent(iPage1.nextCursor)}`)
    ).json();
    expect(iPage2.ideas).toHaveLength(2);
    expect(iPage2.hasMore).toBe(true);
    expect(iPage2.ideas[0].id).not.toBe(iPage1.ideas[1].id);

    const hPage1 = await (await app.request('/api/w/demo-proj/history?limit=2')).json();
    expect(hPage1.commits).toHaveLength(2);
    expect(hPage1.totalCount).toBe(5);
    expect(hPage1.hasMore).toBe(true);
    expect(hPage1.nextCursor).toBeTruthy();

    const hPage2 = await (
      await app.request(`/api/w/demo-proj/history?limit=2&cursor=${encodeURIComponent(hPage1.nextCursor)}`)
    ).json();
    expect(hPage2.commits).toHaveLength(2);
    expect(hPage2.commits[0].id).toBe(hPage1.commits[1].parentId);
  });

  it('supports moving notes into commit history and uploading/serving images with token query auth', async () => {
    const wsRoot = path.join(tmpRoot, 'assets-workspaces');
    await fs.mkdir(path.join(wsRoot, 'doc-site'), { recursive: true });
    const app = createMarkLoomApp({ mode: 'server', workspacesDir: wsRoot });

    const setup = await (
      await app.request('/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'StrongPassword1' }),
      })
    ).json();
    const token = setup.token as string;

    await app.request('/api/w/doc-site/notes/content', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: 'old-doc.md', content: '# 移动前文档\n' }),
    });

    const moveRes = await app.request('/api/w/doc-site/notes/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ fromPath: 'old-doc.md', toPath: 'guides/new-doc.md' }),
    });
    expect(moveRes.status).toBe(200);
    const moveBody = await moveRes.json();
    expect(moveBody.toPath).toBe('guides/new-doc.md');
    expect(moveBody.commit.changes.map((c: { action: string }) => c.action).sort()).toEqual([
      'create',
      'delete',
    ]);

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const formData = new FormData();
    formData.append('file', new File([pngBytes], 'demo.png', { type: 'image/png' }));

    const uploadRes = await app.request('/api/w/doc-site/assets/upload', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    });
    expect(uploadRes.status).toBe(201);
    const uploadBody = await uploadRes.json();
    expect(uploadBody.relPath).toMatch(/^assets\/img_.*\.png$/);

    // 未带 token 访问 server 模式图片应返回 401
    const unauthImg = await app.request(`/api/w/doc-site/assets/${uploadBody.fileName}`);
    expect(unauthImg.status).toBe(401);

    // 带 ?token= 查询参数访问 <img> 资源应成功返回 PNG
    const authImg = await app.request(
      `/api/w/doc-site/assets/${uploadBody.fileName}?token=${encodeURIComponent(token)}`
    );
    expect(authImg.status).toBe(200);
    expect(authImg.headers.get('content-type')).toBe('image/png');
    expect(authImg.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('persists autoSyncOnSave / autoSyncIntervalSec, reports /sync/status, and serves embeddedWebAssets in SEA mode', async () => {
    const wsRoot = path.join(tmpRoot, 'sea-workspaces');
    await fs.mkdir(path.join(wsRoot, 'demo-proj'), { recursive: true });
    await fs.writeFile(path.join(wsRoot, 'demo-proj', 'README.md'), '# SEA Demo\n', 'utf-8');

    const htmlContent = '<!doctype html><html><body><div id="root">MarkLoom</div></body></html>';
    const app = createMarkLoomApp({
      mode: 'local',
      workspacesDir: wsRoot,
      isSea: true,
      embeddedWebAssets: {
        '/index.html': {
          mime: 'text/html; charset=utf-8',
          base64: Buffer.from(htmlContent, 'utf-8').toString('base64'),
        },
      },
    });

    // 1. 保存并验证 autoSyncOnSave / autoSyncIntervalSec 字段
    const saveCfgRes = await app.request('/api/w/demo-proj/sync/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'jianguoyun',
        autoSyncOnSave: false,
        autoSyncIntervalSec: 300,
        jianguoyun: {
          username: 'user@example.com',
          remoteDir: 'MarkLoom',
        },
      }),
    });
    expect(saveCfgRes.status).toBe(200);
    const savedCfg = await saveCfgRes.json();
    expect(savedCfg.config.provider).toBe('jianguoyun');
    expect(savedCfg.config.autoSyncOnSave).toBe(false);
    expect(savedCfg.config.autoSyncIntervalSec).toBe(300);

    // 2. GET /sync/status 返回标准状态结构
    const statusRes = await app.request('/api/w/demo-proj/sync/status');
    expect(statusRes.status).toBe(200);
    const statusBody = await statusRes.json();
    expect(statusBody.status).toMatchObject({
      syncing: false,
      lastSyncAt: null,
      lastError: null,
      lastSummary: null,
    });

    // 3. 验证内嵌前端 HTML 与 SPA 回退路由
    const indexRes = await app.request('/');
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain('<div id="root">MarkLoom</div>');

    const spaFallbackRes = await app.request('/workspace/demo-proj/note');
    expect(spaFallbackRes.status).toBe(200);
    expect(await spaFallbackRes.text()).toContain('MarkLoom');

    // 4. SEA 模式下 /api/mcp/snippet 使用可执行文件路径而非 cli.js
    const snippetRes = await app.request('/api/mcp/snippet?workspace=demo-proj');
    expect(snippetRes.status).toBe(200);
    const snippetBody = await snippetRes.json();
    expect(snippetBody.snippet.mcpServers.markloom.command).toBe(process.execPath);
    expect(snippetBody.snippet.mcpServers.markloom.args[0]).toBe('mcp');
    expect(snippetBody.snippet.mcpServers.markloom.args).toContain('--workspaces');
  });
});
