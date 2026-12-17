import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type IdeaStatus = 'open' | 'claimed';

export interface InboxIdeaAuthor {
  id: string;
  name: string;
  type: 'human' | 'agent';
}

export interface InboxIdea {
  id: string;
  content: string;
  author: InboxIdeaAuthor;
  source: string;
  status: IdeaStatus;
  createdAt: string;
  claimedAt?: string;
  claimedBy?: string;
  claimedWorkspaceId?: string;
  claimedWorkspaceName?: string;
  claimedNotePath?: string;
}

export interface InboxPageResult {
  items: InboxIdea[];
  totalOpen: number;
  totalClaimed: number;
  nextCursor: string | null;
  hasMore: boolean;
}

interface InboxStoreFile {
  ideas: InboxIdea[];
}

interface TombstoneRecord {
  _op: 'remove';
  id: string;
}

interface HotCacheState {
  size: number;
  mtimeMs: number;
  liveMap: Map<string, InboxIdea>;
  liveListDesc: InboxIdea[];
  tombstoneCount: number;
}

interface ArchiveCountEntry {
  size: number;
  mtimeMs: number;
  count: number;
}

type InboxCursorPayload =
  | { stage: 'open'; offset: number }
  | { stage: 'archive'; monthIndex: number; offsetInMonth: number };

function getArchiveMonth(idea: InboxIdea): string {
  const iso = idea.claimedAt || idea.createdAt || '';
  const month = iso.slice(0, 7);
  return /^\d{4}-\d{2}$/.test(month) ? month : 'unknown';
}

function sortArchiveMonthsDesc(months: Iterable<string>): string[] {
  return Array.from(new Set(months)).sort((a, b) => {
    if (a === 'unknown') return 1;
    if (b === 'unknown') return -1;
    return b.localeCompare(a);
  });
}

function encodeCursor(payload: InboxCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
}

function decodeCursor(raw?: string): InboxCursorPayload | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw.trim(), 'base64url').toString('utf-8')
    ) as Partial<InboxCursorPayload>;
    if (parsed.stage === 'open' && typeof parsed.offset === 'number' && parsed.offset >= 0) {
      return { stage: 'open', offset: Math.floor(parsed.offset) };
    }
    if (
      parsed.stage === 'archive' &&
      typeof parsed.monthIndex === 'number' &&
      parsed.monthIndex >= 0 &&
      typeof parsed.offsetInMonth === 'number' &&
      parsed.offsetInMonth >= 0
    ) {
      return {
        stage: 'archive',
        monthIndex: Math.floor(parsed.monthIndex),
        offsetInMonth: Math.floor(parsed.offsetInMonth),
      };
    }
  } catch {
    // 非法游标交由下方抛错
  }
  throw new Error('非法的全局灵感分页游标');
}

async function atomicWriteText(filePath: string, body: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fs.writeFile(tmp, body, 'utf-8');
  await fs.rename(tmp, filePath);
}

async function backupLegacyFile(srcPath: string): Promise<void> {
  const bakPath = `${srcPath}.migrated.bak`;
  try {
    await fs.access(bakPath);
    await fs.rm(srcPath, { force: true });
  } catch {
    try {
      await fs.rename(srcPath, bakPath);
    } catch {
      // 忽略并发清理场景
    }
  }
}

function countLinesInBuffer(buf: Buffer): number {
  let count = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a) count++;
  }
  if (buf.length > 0 && buf[buf.length - 1] !== 0x0a) {
    count++;
  }
  return count;
}

export class GlobalInboxStore {
  private readonly hubDataDir: string;
  private readonly legacyFilePath: string;
  private readonly inboxDir: string;
  private readonly v2OpenPath: string;
  private readonly v2IndexPath: string;
  private readonly openLogPath: string;
  private readonly archiveDir: string;
  private queue: Promise<unknown> = Promise.resolve();
  private hotCache: HotCacheState | null = null;
  private readonly archiveCountCache = new Map<string, ArchiveCountEntry>();

  constructor(hubDataDir: string) {
    this.hubDataDir = path.resolve(hubDataDir);
    this.legacyFilePath = path.join(this.hubDataDir, 'inbox.json');
    this.inboxDir = path.join(this.hubDataDir, 'inbox');
    this.v2OpenPath = path.join(this.inboxDir, 'open.json');
    this.v2IndexPath = path.join(this.inboxDir, 'index.json');
    this.openLogPath = path.join(this.inboxDir, 'open.jsonl');
    this.archiveDir = path.join(this.inboxDir, 'archive');
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(fn);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private archiveMonthPath(month: string): string {
    if (!/^(?:\d{4}-\d{2}|unknown)$/.test(month)) {
      throw new Error(`非法的归档月份标识: ${month}`);
    }
    return path.join(this.archiveDir, `${month}.jsonl`);
  }

  private async ensureMigratedLocked(): Promise<void> {
    try {
      await fs.access(this.openLogPath);
      return;
    } catch {
      // 尚未初始化或需要从旧格式迁移
    }

    await fs.mkdir(this.archiveDir, { recursive: true });

    // 1. 兼容迁移 V2（inbox/open.json + inbox/index.json）
    let v2OpenIdeas: InboxIdea[] | null = null;
    try {
      const raw = await fs.readFile(this.v2OpenPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<InboxStoreFile>;
      v2OpenIdeas = Array.isArray(parsed.ideas) ? parsed.ideas : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (v2OpenIdeas !== null) {
      v2OpenIdeas.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const logBody =
        v2OpenIdeas.length > 0
          ? `${v2OpenIdeas.map((item) => JSON.stringify(item)).join('\n')}\n`
          : '';
      await atomicWriteText(this.openLogPath, logBody);
      await backupLegacyFile(this.v2OpenPath);
      await backupLegacyFile(this.v2IndexPath);
      return;
    }

    // 2. 兼容迁移 V1（inbox.json）
    let legacyIdeas: InboxIdea[] | null = null;
    try {
      const raw = await fs.readFile(this.legacyFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<InboxStoreFile>;
      legacyIdeas = Array.isArray(parsed.ideas) ? parsed.ideas : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (legacyIdeas !== null) {
      const openIdeas: InboxIdea[] = [];
      const byMonth = new Map<string, InboxIdea[]>();

      for (const item of legacyIdeas) {
        if (item.status === 'claimed') {
          const month = getArchiveMonth(item);
          const list = byMonth.get(month) ?? [];
          list.push(item);
          byMonth.set(month, list);
        } else {
          openIdeas.push(item);
        }
      }

      openIdeas.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const openBody =
        openIdeas.length > 0
          ? `${openIdeas.map((item) => JSON.stringify(item)).join('\n')}\n`
          : '';
      await atomicWriteText(this.openLogPath, openBody);

      for (const [month, items] of byMonth.entries()) {
        items.sort((a, b) =>
          (a.claimedAt || a.createdAt).localeCompare(b.claimedAt || b.createdAt)
        );
        const content = `${items.map((item) => JSON.stringify(item)).join('\n')}\n`;
        await atomicWriteText(this.archiveMonthPath(month), content);
      }

      await backupLegacyFile(this.legacyFilePath);
      return;
    }

    // 3. 全新空白库
    await atomicWriteText(this.openLogPath, '');
  }

  private async ensureHotCache(): Promise<HotCacheState> {
    await this.ensureMigratedLocked();
    const stat = await fs.stat(this.openLogPath);

    if (
      this.hotCache &&
      this.hotCache.size === stat.size &&
      this.hotCache.mtimeMs === stat.mtimeMs
    ) {
      return this.hotCache;
    }

    const raw = await fs.readFile(this.openLogPath, 'utf-8');
    const liveMap = new Map<string, InboxIdea>();
    let tombstoneCount = 0;

    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const record = JSON.parse(trimmed) as InboxIdea | TombstoneRecord;
      if ('_op' in record && record._op === 'remove') {
        liveMap.delete(record.id);
        tombstoneCount++;
      } else {
        const idea = record as InboxIdea;
        liveMap.set(idea.id, idea);
      }
    }

    const liveListDesc = Array.from(liveMap.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );

    this.hotCache = {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      liveMap,
      liveListDesc,
      tombstoneCount,
    };
    return this.hotCache;
  }

  private insertHotDesc(list: InboxIdea[], idea: InboxIdea): void {
    if (list.length === 0 || list[0].createdAt <= idea.createdAt) {
      list.unshift(idea);
      return;
    }
    const idx = list.findIndex((item) => item.createdAt <= idea.createdAt);
    if (idx === -1) {
      list.push(idea);
    } else {
      list.splice(idx, 0, idea);
    }
  }

  private async compactOpenLogIfNeededLocked(hot: HotCacheState): Promise<void> {
    if (hot.tombstoneCount < 200 || hot.tombstoneCount < hot.liveMap.size) {
      return;
    }

    // 按时间升序重写存活条目以保持后续追加按时间单调顺序
    const liveAsc = [...hot.liveListDesc].reverse();
    const body =
      liveAsc.length > 0 ? `${liveAsc.map((item) => JSON.stringify(item)).join('\n')}\n` : '';
    await atomicWriteText(this.openLogPath, body);
    const st = await fs.stat(this.openLogPath);
    hot.size = st.size;
    hot.mtimeMs = st.mtimeMs;
    hot.tombstoneCount = 0;
  }

  private async listArchiveMonthsDesc(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.archiveDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
    const months = entries
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => name.slice(0, -6))
      .filter((m) => /^(?:\d{4}-\d{2}|unknown)$/.test(m));
    return sortArchiveMonthsDesc(months);
  }

  private async countArchiveMonthLines(month: string): Promise<number> {
    const filePath = this.archiveMonthPath(month);
    const st = await fs.stat(filePath);
    const cached = this.archiveCountCache.get(month);
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      return cached.count;
    }
    const buf = await fs.readFile(filePath);
    const count = countLinesInBuffer(buf);
    this.archiveCountCache.set(month, {
      size: st.size,
      mtimeMs: st.mtimeMs,
      count,
    });
    return count;
  }

  private async getArchiveStats(): Promise<{ claimedCount: number; archiveMonths: string[] }> {
    const archiveMonths = await this.listArchiveMonthsDesc();
    let claimedCount = 0;
    for (const month of archiveMonths) {
      claimedCount += await this.countArchiveMonthLines(month);
    }
    return { claimedCount, archiveMonths };
  }

  private async readMonthArchiveDesc(month: string): Promise<InboxIdea[]> {
    try {
      const raw = await fs.readFile(this.archiveMonthPath(month), 'utf-8');
      const parsed: InboxIdea[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        parsed.push(JSON.parse(trimmed) as InboxIdea);
      }
      parsed.sort((a, b) =>
        (b.claimedAt || b.createdAt).localeCompare(a.claimedAt || a.createdAt)
      );
      return parsed;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }

  async getStats(): Promise<{ openCount: number; claimedCount: number }> {
    return this.runExclusive(async () => {
      const hot = await this.ensureHotCache();
      const archiveStats = await this.getArchiveStats();
      return {
        openCount: hot.liveListDesc.length,
        claimedCount: archiveStats.claimedCount,
      };
    });
  }

  /**
   * 游标分页读取灵感池：open 只读热日志，claimed 按月分片懒加载。
   */
  async listIdeasPage(options: {
    status?: 'open' | 'claimed' | 'all';
    limit?: number;
    cursor?: string;
  } = {}): Promise<InboxPageResult> {
    const status = options.status ?? 'all';
    const limit = Math.max(1, Math.min(options.limit ?? 30, 200));
    const cursor = decodeCursor(options.cursor);

    const { hot, archiveStats } = await this.runExclusive(async () => {
      const h = await this.ensureHotCache();
      const a = await this.getArchiveStats();
      return { hot: h, archiveStats: a };
    });

    const need = limit + 1;
    const collected: Array<{ idea: InboxIdea; pos: InboxCursorPayload }> = [];

    if (status === 'open' || (status === 'all' && (!cursor || cursor.stage === 'open'))) {
      const startOffset = cursor?.stage === 'open' ? cursor.offset : 0;
      const openIdeas = hot.liveListDesc;
      for (let i = startOffset; i < openIdeas.length && collected.length < need; i++) {
        collected.push({
          idea: openIdeas[i],
          pos: { stage: 'open', offset: i },
        });
      }
    }

    if (status === 'claimed' || (status === 'all' && collected.length < need)) {
      const startMonthIndex = cursor?.stage === 'archive' ? cursor.monthIndex : 0;
      let offsetInMonth = cursor?.stage === 'archive' ? cursor.offsetInMonth : 0;

      for (
        let m = startMonthIndex;
        m < archiveStats.archiveMonths.length && collected.length < need;
        m++
      ) {
        const month = archiveStats.archiveMonths[m];
        const monthIdeas = await this.readMonthArchiveDesc(month);
        for (let j = offsetInMonth; j < monthIdeas.length && collected.length < need; j++) {
          collected.push({
            idea: monthIdeas[j],
            pos: { stage: 'archive', monthIndex: m, offsetInMonth: j },
          });
        }
        offsetInMonth = 0;
      }
    }

    const hasMore = collected.length > limit;
    const items = collected.slice(0, limit).map((entry) => entry.idea);
    const nextCursor = hasMore ? encodeCursor(collected[limit].pos) : null;

    return {
      items,
      totalOpen: hot.liveListDesc.length,
      totalClaimed: archiveStats.claimedCount,
      nextCursor,
      hasMore,
    };
  }

  /**
   * 兼容接口：拉取指定状态的灵感列表（新逻辑建议优先使用 listIdeasPage）。
   */
  async listIdeas(status: 'open' | 'claimed' | 'all' = 'all'): Promise<InboxIdea[]> {
    const all: InboxIdea[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.listIdeasPage({ status, limit: 200, cursor });
      all.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return all;
  }

  async getIdea(id: string): Promise<InboxIdea | null> {
    const hot = await this.runExclusive(() => this.ensureHotCache());
    const openHit = hot.liveMap.get(id);
    if (openHit) return openHit;

    const months = await this.listArchiveMonthsDesc();
    for (const month of months) {
      const monthIdeas = await this.readMonthArchiveDesc(month);
      const hit = monthIdeas.find((item) => item.id === id);
      if (hit) return hit;
    }
    return null;
  }

  async addIdea(input: {
    content: string;
    author: InboxIdeaAuthor;
    source?: string;
  }): Promise<InboxIdea> {
    const clean = input.content.trim();
    if (!clean) {
      throw new Error('想法内容不能为空');
    }

    return this.runExclusive(async () => {
      const hot = await this.ensureHotCache();
      const idea: InboxIdea = {
        id: `idea_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        content: clean,
        author: input.author,
        source: input.source?.trim() || 'web',
        status: 'open',
        createdAt: new Date().toISOString(),
      };

      const line = `${JSON.stringify(idea)}\n`;
      await fs.appendFile(this.openLogPath, line, 'utf-8');
      const st = await fs.stat(this.openLogPath);

      hot.liveMap.set(idea.id, idea);
      this.insertHotDesc(hot.liveListDesc, idea);
      hot.size = st.size;
      hot.mtimeMs = st.mtimeMs;
      return idea;
    });
  }

  async deleteIdea(id: string): Promise<boolean> {
    return this.runExclusive(async () => {
      const hot = await this.ensureHotCache();
      if (hot.liveMap.has(id)) {
        const tomb: TombstoneRecord = { _op: 'remove', id };
        await fs.appendFile(this.openLogPath, `${JSON.stringify(tomb)}\n`, 'utf-8');
        const st = await fs.stat(this.openLogPath);

        hot.liveMap.delete(id);
        const idx = hot.liveListDesc.findIndex((item) => item.id === id);
        if (idx !== -1) hot.liveListDesc.splice(idx, 1);
        hot.tombstoneCount++;
        hot.size = st.size;
        hot.mtimeMs = st.mtimeMs;

        await this.compactOpenLogIfNeededLocked(hot);
        return true;
      }

      const months = await this.listArchiveMonthsDesc();
      for (const month of months) {
        const monthIdeas = await this.readMonthArchiveDesc(month);
        const remaining = monthIdeas.filter((item) => item.id !== id);
        if (remaining.length !== monthIdeas.length) {
          if (remaining.length === 0) {
            await fs.rm(this.archiveMonthPath(month), { force: true });
            this.archiveCountCache.delete(month);
          } else {
            remaining.sort((a, b) =>
              (a.claimedAt || a.createdAt).localeCompare(b.claimedAt || b.createdAt)
            );
            const body = `${remaining.map((item) => JSON.stringify(item)).join('\n')}\n`;
            await atomicWriteText(this.archiveMonthPath(month), body);
            const st = await fs.stat(this.archiveMonthPath(month));
            this.archiveCountCache.set(month, {
              size: st.size,
              mtimeMs: st.mtimeMs,
              count: remaining.length,
            });
          }
          return true;
        }
      }

      return false;
    });
  }

  async markClaimed(
    id: string,
    info: {
      claimedBy: string;
      workspaceId: string;
      workspaceName: string;
      notePath: string;
    }
  ): Promise<InboxIdea> {
    return this.runExclusive(async () => {
      const hot = await this.ensureHotCache();
      const target = hot.liveMap.get(id);

      if (!target) {
        const months = await this.listArchiveMonthsDesc();
        for (const month of months) {
          const monthIdeas = await this.readMonthArchiveDesc(month);
          if (monthIdeas.some((item) => item.id === id)) {
            throw new Error('该条灵感已被认领过，不能重复认领');
          }
        }
        throw new Error(`未找到该条灵感记录: ${id}`);
      }

      const claimedItem: InboxIdea = {
        ...target,
        status: 'claimed',
        claimedAt: new Date().toISOString(),
        claimedBy: info.claimedBy,
        claimedWorkspaceId: info.workspaceId,
        claimedWorkspaceName: info.workspaceName,
        claimedNotePath: info.notePath,
      };

      const month = getArchiveMonth(claimedItem);
      const archiveFile = this.archiveMonthPath(month);
      await fs.mkdir(this.archiveDir, { recursive: true });
      const prevArchive = this.archiveCountCache.get(month);
      await fs.appendFile(archiveFile, `${JSON.stringify(claimedItem)}\n`, 'utf-8');
      const archiveStat = await fs.stat(archiveFile);
      if (prevArchive && archiveStat.size > prevArchive.size) {
        this.archiveCountCache.set(month, {
          size: archiveStat.size,
          mtimeMs: archiveStat.mtimeMs,
          count: prevArchive.count + 1,
        });
      }

      const tomb: TombstoneRecord = { _op: 'remove', id };
      await fs.appendFile(this.openLogPath, `${JSON.stringify(tomb)}\n`, 'utf-8');
      const st = await fs.stat(this.openLogPath);

      hot.liveMap.delete(id);
      const idx = hot.liveListDesc.findIndex((item) => item.id === id);
      if (idx !== -1) hot.liveListDesc.splice(idx, 1);
      hot.tombstoneCount++;
      hot.size = st.size;
      hot.mtimeMs = st.mtimeMs;

      await this.compactOpenLogIfNeededLocked(hot);
      return claimedItem;
    });
  }
}
