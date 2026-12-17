import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GlobalInboxStore,
  HistoryStore,
  type DocCommit,
  type InboxIdea,
} from '../src/index.js';

describe('Scale Pagination & Hot/Cold Archiving', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-scale-'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('handles 10,000+ global ideas via hot/cold sharding, fast open reads, cursor paging & legacy migration', async () => {
    // 1. 先验证旧版单文件 inbox.json 自动无损迁移
    const legacyHub = path.join(tmpRoot, 'legacy-hub');
    await fs.mkdir(legacyHub, { recursive: true });
    const legacyItems: InboxIdea[] = [
      {
        id: 'idea_open_1',
        content: '待认领的新需求',
        author: { id: 'u1', name: 'LingYun', type: 'human' },
        source: 'mobile',
        status: 'open',
        createdAt: '2026-12-16T08:00:00.000Z',
      },
      {
        id: 'idea_claimed_old',
        content: '11 月已认领的老想法',
        author: { id: 'u1', name: 'LingYun', type: 'human' },
        source: 'web',
        status: 'claimed',
        createdAt: '2026-11-10T08:00:00.000Z',
        claimedAt: '2026-11-11T08:00:00.000Z',
        claimedBy: 'LingYun',
        claimedWorkspaceId: 'proj-a',
        claimedWorkspaceName: '项目 A',
        claimedNotePath: 'Inbox.md',
      },
    ];
    await fs.writeFile(
      path.join(legacyHub, 'inbox.json'),
      JSON.stringify({ ideas: legacyItems }, null, 2),
      'utf-8'
    );

    const legacyStore = new GlobalInboxStore(legacyHub);
    const migOpen = await legacyStore.listIdeasPage({ status: 'open', limit: 20 });
    expect(migOpen.items.map((i) => i.id)).toEqual(['idea_open_1']);
    expect(migOpen.totalClaimed).toBe(1);

    const migClaimed = await legacyStore.listIdeasPage({ status: 'claimed', limit: 20 });
    expect(migClaimed.items.map((i) => i.id)).toEqual(['idea_claimed_old']);
    await expect(fs.access(path.join(legacyHub, 'inbox.json.migrated.bak'))).resolves.toBeUndefined();

    // 2. 构造 10,000 条跨 4 个月归档 + 15 条 open 热记录测试极限性能与游标分页
    const scaleHub = path.join(tmpRoot, 'scale-hub');
    const inboxDir = path.join(scaleHub, 'inbox');
    const archiveDir = path.join(inboxDir, 'archive');
    await fs.mkdir(archiveDir, { recursive: true });

    const months = ['2026-09', '2026-10', '2026-11', '2026-12'];
    const perMonth = 2500;
    const baseMs = Date.parse('2026-09-01T00:00:00.000Z');
    let targetMiddleId = '';

    for (let m = 0; m < months.length; m++) {
      const month = months[m];
      const lines: string[] = [];
      for (let i = 0; i < perMonth; i++) {
        const seq = m * perMonth + i;
        const iso = new Date(baseMs + m * 31 * 86400 * 1000 + i * 1000).toISOString();
        const id = `idea_arc_${seq}`;
        if (m === 1 && i === 1234) targetMiddleId = id;
        const item: InboxIdea = {
          id,
          content: `归档历史灵感条目 #${seq}（含多字节中文校验）`,
          author: { id: 'u1', name: 'LingYun', type: 'human' },
          source: 'mobile',
          status: 'claimed',
          createdAt: iso,
          claimedAt: iso,
          claimedBy: 'LingYun',
          claimedWorkspaceId: 'proj-a',
          claimedWorkspaceName: '项目 A',
          claimedNotePath: 'Inbox.md',
        };
        lines.push(JSON.stringify(item));
      }
      await fs.writeFile(path.join(archiveDir, `${month}.jsonl`), `${lines.join('\n')}\n`, 'utf-8');
    }

    const openItems: InboxIdea[] = Array.from({ length: 15 }, (_, i) => ({
      id: `idea_hot_${i}`,
      content: `热区待认领灵感 #${i}`,
      author: { id: 'u1', name: 'LingYun', type: 'human' },
      source: 'mobile',
      status: 'open',
      createdAt: new Date(Date.parse('2026-12-17T00:00:00.000Z') + i * 1000).toISOString(),
    }));
    await fs.writeFile(
      path.join(inboxDir, 'open.json'),
      JSON.stringify({ ideas: openItems }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(inboxDir, 'index.json'),
      JSON.stringify({
        openCount: 15,
        claimedCount: 10000,
        archiveMonths: [...months].reverse(),
      }),
      'utf-8'
    );

    const store = new GlobalInboxStore(scaleHub);

    // 读热数据与新增热数据耗时应极低且完全隔离冷归档
    const tOpenStart = performance.now();
    const openPage = await store.listIdeasPage({ status: 'open', limit: 30 });
    const tOpenMs = performance.now() - tOpenStart;
    expect(openPage.items).toHaveLength(15);
    expect(openPage.totalOpen).toBe(15);
    expect(openPage.totalClaimed).toBe(10000);
    expect(openPage.hasMore).toBe(false);
    expect(tOpenMs).toBeLessThan(150);
    // V2 open.json 应已无损迁移至 open.jsonl 并备份
    await expect(fs.access(path.join(inboxDir, 'open.jsonl'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(inboxDir, 'open.json.migrated.bak'))).resolves.toBeUndefined();

    const tAddStart = performance.now();
    await store.addIdea({
      content: '新来的第 16 条热区灵感',
      author: { id: 'u1', name: 'LingYun', type: 'human' },
      source: 'mobile',
    });
    const tAddMs = performance.now() - tAddStart;
    expect(tAddMs).toBeLessThan(150);
    expect((await store.getStats()).openCount).toBe(16);

    // 连续游标翻 3 页归档（每页 40 条）并跨 open -> claimed 验证 'all'
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let pageNo = 0; pageNo < 3; pageNo++) {
      const page = await store.listIdeasPage({ status: 'claimed', limit: 40, cursor });
      expect(page.items).toHaveLength(40);
      expect(page.hasMore).toBe(true);
      for (let k = 0; k < page.items.length; k++) {
        expect(seen.has(page.items[k].id)).toBe(false);
        seen.add(page.items[k].id);
        if (k > 0) {
          const prevTime = page.items[k - 1].claimedAt!;
          const curTime = page.items[k].claimedAt!;
          expect(prevTime >= curTime).toBe(true);
        }
      }
      cursor = page.nextCursor!;
    }
    expect(seen.size).toBe(120);

    // 测试跨越 open -> archive 的 'all' 翻页
    const allP1 = await store.listIdeasPage({ status: 'all', limit: 10 });
    const allP2 = await store.listIdeasPage({ status: 'all', limit: 10, cursor: allP1.nextCursor! });
    expect(allP1.items).toHaveLength(10);
    expect(allP2.items).toHaveLength(10);
    expect(allP2.items.filter((x) => x.status === 'open')).toHaveLength(6);
    expect(allP2.items.filter((x) => x.status === 'claimed')).toHaveLength(4);

    // 删除中间月份的某个归档条目
    expect(await store.deleteIdea(targetMiddleId)).toBe(true);
    expect((await store.getStats()).claimedCount).toBe(9999);
    expect(await store.getIdea(targetMiddleId)).toBeNull();
  });

  it('reads 3,000+ deep commits via 64KB chunked reverse scan without UTF-8 corruption & auto-rebuilds missing log index', async () => {
    // 1. 3,000 条带长中文的多块跨越提交（总大小 > 800KB，必然跨 >12 个 64KB 块边界）
    const deepProj = path.join(tmpRoot, 'deep-history-proj');
    const histDir = path.join(deepProj, '.markloom', 'history');
    await fs.mkdir(path.join(histDir, 'blobs'), { recursive: true });
    await fs.mkdir(path.join(histDir, 'commits'), { recursive: true });

    const total = 3000;
    const logLines: string[] = [];
    let prevId: string | null = null;
    for (let i = 1; i <= total; i++) {
      const id = `cmt_${1700000000000 + i}_${i.toString(16).padStart(6, '0')}`;
      const isDeepTarget = i === 500;
      const commit: DocCommit = {
        id,
        shortId: i.toString(16).padStart(7, '0'),
        parentId: prevId,
        message: isDeepTarget
          ? '深埋在第500条的特殊中文提交记录🎯'
          : `第 ${i} 次协作文档迭代提交：补充设计细节与中文排版验证块`,
        author: isDeepTarget
          ? { id: 'needle-agent', name: 'NeedleAgent', type: 'agent' }
          : { id: i % 2 === 0 ? 'agent-a' : 'user-b', name: i % 2 === 0 ? 'Agent-A' : '人类协作者', type: i % 2 === 0 ? 'agent' : 'human' },
        source: i % 2 === 0 ? 'mcp' : 'web',
        createdAt: new Date(1700000000000 + i * 1000).toISOString(),
        changes: [
          {
            path: `docs/chapter-${(i % 20) + 1}.md`,
            action: 'update',
            beforeHash: null,
            afterHash: null,
            addedCount: 3,
            removedCount: 1,
          },
        ],
      };
      logLines.push(JSON.stringify(commit));
      prevId = id;
    }
    const logBufferStr = `${logLines.join('\n')}\n`;
    expect(Buffer.byteLength(logBufferStr, 'utf-8')).toBeGreaterThan(512 * 1024);

    await fs.writeFile(path.join(histDir, 'log.jsonl'), logBufferStr, 'utf-8');
    await fs.writeFile(
      path.join(histDir, 'head.json'),
      JSON.stringify({
        headCommitId: prevId,
        commitCount: total,
        updatedAt: new Date().toISOString(),
        tree: {},
      }),
      'utf-8'
    );

    const history = new HistoryStore(deepProj);

    expect(await history.getCommitCount()).toBe(3000);

    // 首页只读尾部块
    const tPageStart = performance.now();
    const p1 = await history.listCommitsPage({ limit: 30 });
    const tPageMs = performance.now() - tPageStart;
    expect(p1.commits).toHaveLength(30);
    expect(p1.totalCount).toBe(3000);
    expect(p1.hasMore).toBe(true);
    expect(p1.commits[0].id).toBe(prevId);
    expect(tPageMs).toBeLessThan(150);

    // 连续翻 4 页验证 parentId 严格衔接、零重零漏、中文零乱码
    const collected: DocCommit[] = [];
    let cur: string | undefined;
    for (let pageNo = 0; pageNo < 4; pageNo++) {
      const page = await history.listCommitsPage({ limit: 30, cursor: cur });
      expect(page.commits).toHaveLength(30);
      for (const c of page.commits) {
        expect(c.message).not.toContain('\uFFFD');
        collected.push(c);
      }
      cur = page.nextCursor!;
    }
    expect(collected).toHaveLength(120);
    for (let i = 0; i < collected.length - 1; i++) {
      expect(collected[i].parentId).toBe(collected[i + 1].id);
    }

    // 跨块过滤深埋第 500 条的特殊中文提交
    const filtered = await history.listCommitsPage({ authorName: 'NeedleAgent', limit: 10 });
    expect(filtered.commits).toHaveLength(1);
    expect(filtered.commits[0].message).toBe('深埋在第500条的特殊中文提交记录🎯');
    expect(filtered.hasMore).toBe(false);

    // 2. 验证删掉 commits.idx.jsonl 后能从 log.jsonl 自动自愈重建字节偏移索引
    await fs.rm(path.join(histDir, 'commits.idx.jsonl'), { force: true });
    const midDetail = await history.getCommitDetail('cmt_1700000000500_0001f4');
    expect(midDetail?.message).toBe('深埋在第500条的特殊中文提交记录🎯');
    await expect(fs.access(path.join(histDir, 'commits.idx.jsonl'))).resolves.toBeUndefined();

    // 3. 验证纯 Pack + WAL 检查点架构（文件数 <= 6 且跨实例同步与精确回滚）
    const packProj = path.join(tmpRoot, 'pack-proj');
    await fs.mkdir(packProj, { recursive: true });
    const packStoreA = new HistoryStore(packProj);
    const packStoreB = new HistoryStore(packProj);
    await packStoreA.ensureBaseline();

    const commitIds: string[] = [];
    for (let i = 1; i <= 450; i++) {
      const content = `# Pack 测试\n\n第 ${i} 版内容。\n`;
      await fs.writeFile(path.join(packProj, 'doc.md'), content, 'utf-8');
      const actorStore = i % 50 === 0 ? packStoreB : packStoreA;
      const cmt = await actorStore.recordFileChanges({
        changes: [{ path: 'doc.md', afterContent: content }],
        message: `Pack 提交 #${i}`,
        author: { id: 'u1', name: 'LingYun', type: 'human' },
        source: 'web',
      });
      commitIds.push(cmt!.id);
    }

    const histEntries = await fs.readdir(path.join(packProj, '.markloom', 'history'));
    expect(histEntries.length).toBeLessThanOrEqual(6);
    expect(histEntries).not.toContain('blobs');
    expect(histEntries).not.toContain('commits');

    const coldPack = new HistoryStore(packProj);
    expect(await coldPack.getCommitCount()).toBe(450);

    const firstDetail = await coldPack.getCommitDetail(commitIds[0]);
    expect(firstDetail?.fileDiffs[0].diff.lines.some((l) => l.value.includes('第 1 版内容'))).toBe(
      true
    );

    // 回滚第 250 条提交（撤销第 250 条改动 -> 恢复到第 249 版内容）
    const rb = await coldPack.rollbackCommit(commitIds[249], {
      mode: 'before',
      actor: { id: 'u1', name: 'LingYun', type: 'human' },
    });
    expect(rb.source).toBe('rollback');
    expect(await fs.readFile(path.join(packProj, 'doc.md'), 'utf-8')).toContain('第 249 版内容');

    // 4. 验证老版本散文件仓库（blobs/*.md + commits/*.json）无缝迁移与可读回滚
    const legacyProj = path.join(tmpRoot, 'legacy-history-proj');
    const legHist = path.join(legacyProj, '.markloom', 'history');
    await fs.mkdir(path.join(legHist, 'blobs'), { recursive: true });
    await fs.mkdir(path.join(legHist, 'commits'), { recursive: true });
    const { computeContentHash } = await import('../src/vault.js');
    const v1Text = '# 老仓库文档\n\nv1 原文\n';
    const v2Text = '# 老仓库文档\n\nv2 改动\n';
    const h1 = computeContentHash(v1Text);
    const h2 = computeContentHash(v2Text);
    await fs.writeFile(path.join(legHist, 'blobs', `${h1}.md`), v1Text, 'utf-8');
    await fs.writeFile(path.join(legHist, 'blobs', `${h2}.md`), v2Text, 'utf-8');
    await fs.writeFile(path.join(legacyProj, 'old.md'), v2Text, 'utf-8');

    const c1: DocCommit = {
      id: 'cmt_legacy_001',
      shortId: 'legacy1',
      parentId: null,
      message: '老格式创建',
      author: { id: 'u1', name: 'OldUser', type: 'human' },
      source: 'web',
      createdAt: '2026-10-01T00:00:00.000Z',
      changes: [{ path: 'old.md', action: 'create', beforeHash: null, afterHash: h1, addedCount: 3, removedCount: 0 }],
    };
    const c2: DocCommit = {
      id: 'cmt_legacy_002',
      shortId: 'legacy2',
      parentId: 'cmt_legacy_001',
      message: '老格式更新',
      author: { id: 'a1', name: 'OldAgent', type: 'agent' },
      source: 'mcp',
      createdAt: '2026-10-02T00:00:00.000Z',
      changes: [{ path: 'old.md', action: 'update', beforeHash: h1, afterHash: h2, addedCount: 1, removedCount: 1 }],
    };
    await fs.writeFile(path.join(legHist, 'commits', 'cmt_legacy_001.json'), JSON.stringify(c1), 'utf-8');
    await fs.writeFile(path.join(legHist, 'commits', 'cmt_legacy_002.json'), JSON.stringify(c2), 'utf-8');
    await fs.writeFile(
      path.join(legHist, 'head.json'),
      JSON.stringify({
        headCommitId: 'cmt_legacy_002',
        updatedAt: '2026-10-02T00:00:00.000Z',
        tree: { 'old.md': { hash: h2, size: Buffer.byteLength(v2Text) } },
      }),
      'utf-8'
    );

    const legacyStore = new HistoryStore(legacyProj);
    const legPage = await legacyStore.listCommitsPage({ limit: 10 });
    expect(legPage.totalCount).toBe(2);
    expect(legPage.commits.map((c) => c.id)).toEqual(['cmt_legacy_002', 'cmt_legacy_001']);

    const legDetail = await legacyStore.getCommitDetail('cmt_legacy_002');
    expect(legDetail?.fileDiffs[0].diff.addedCount).toBe(1);
    await legacyStore.rollbackCommit('cmt_legacy_002', {
      mode: 'before',
      actor: { id: 'u1', name: 'Migrator', type: 'human' },
    });
    expect(await fs.readFile(path.join(legacyProj, 'old.md'), 'utf-8')).toBe(v1Text);
  });

  it('sustains high-frequency serial addIdea + markClaimed with log compaction & cross-instance stat sync', async () => {
    const hub = path.join(tmpRoot, 'serial-write-hub');
    const storeA = new GlobalInboxStore(hub);
    const storeB = new GlobalInboxStore(hub);

    const addedIds: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const idea = await storeA.addIdea({
        content: `高频串行写入测试 #${i}`,
        author: { id: 'u1', name: 'LingYun', type: 'human' },
        source: 'mobile',
      });
      addedIds.push(idea.id);
    }

    expect((await storeA.getStats()).openCount).toBe(1000);

    // 认领 600 条，触发墓碑自动压缩
    for (let i = 0; i < 600; i++) {
      await storeA.markClaimed(addedIds[i], {
        claimedBy: 'LingYun',
        workspaceId: 'proj-serial',
        workspaceName: '压测项目',
        notePath: 'Inbox.md',
      });
    }

    expect(await storeA.getStats()).toEqual({ openCount: 400, claimedCount: 600 });

    // 验证另一个独立实例通过 stat 自动同步感知变化
    expect(await storeB.getStats()).toEqual({ openCount: 400, claimedCount: 600 });
    await storeB.addIdea({
      content: '跨进程 B 写入的条目',
      author: { id: 'agent-b', name: 'Agent-B', type: 'agent' },
      source: 'mcp',
    });
    expect(await storeA.getStats()).toEqual({ openCount: 401, claimedCount: 600 });
  });
});
