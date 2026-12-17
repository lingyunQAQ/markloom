import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { computeLineDiff, type LineDiffSummary } from './markdown-utils.js';
import { computeContentHash, IGNORED_DIR_NAMES, resolveSafePath } from './vault.js';

export type CommitAuthorType = 'human' | 'agent' | 'system';

export type CommitSource =
  | 'web'
  | 'mcp'
  | 'proposal'
  | 'inbox_claim'
  | 'inbox'
  | 'external_scan'
  | 'rollback'
  | 'sync'
  | 'system';

export interface CommitActor {
  id: string;
  name: string;
  type: CommitAuthorType;
}

export interface CommitFileChange {
  path: string;
  action: 'create' | 'update' | 'delete';
  beforeHash: string | null;
  afterHash: string | null;
  addedCount: number;
  removedCount: number;
}

export interface DocCommit {
  id: string;
  shortId: string;
  parentId: string | null;
  message: string;
  author: CommitActor;
  reviewedBy?: { id: string; name: string };
  source: CommitSource;
  proposalId?: string;
  createdAt: string;
  changes: CommitFileChange[];
}

export interface CommitDetail extends DocCommit {
  fileDiffs: Array<CommitFileChange & { diff: LineDiffSummary }>;
}

export interface ExternalChangeItem extends CommitFileChange {
  diff: LineDiffSummary;
}

export interface CommitPageResult {
  commits: DocCommit[];
  totalCount: number;
  nextCursor: string | null;
  hasMore: boolean;
}

interface HistoryHeadState {
  headCommitId: string | null;
  commitCount: number;
  updatedAt: string;
  tree: Record<string, { hash: string; size: number }>;
}

interface HeadWalEntry {
  headCommitId: string | null;
  commitCount: number;
  updatedAt: string;
  upserts?: Record<string, { hash: string; size: number }>;
  deletes?: string[];
}

interface OffsetEntry {
  offset: number;
  length: number;
}

interface BlobIndexCache {
  idxSize: number;
  idxMtimeMs: number;
  packSize: number;
  map: Map<string, OffsetEntry>;
}

interface CommitIndexCache {
  idxSize: number;
  idxMtimeMs: number;
  logSize: number;
  map: Map<string, OffsetEntry>;
}

interface HeadCacheState {
  headSize: number;
  headMtimeMs: number;
  walSize: number;
  walMtimeMs: number;
  walLines: number;
  state: HistoryHeadState;
}

export interface RecordChangeInput {
  path: string;
  beforeContent?: string | null;
  afterContent: string | null;
}

export interface HistoryTransaction {
  recordFileChanges: (input: {
    changes: RecordChangeInput[];
    message: string;
    author: CommitActor;
    source: CommitSource;
    reviewedBy?: { id: string; name: string };
    proposalId?: string;
  }) => Promise<DocCommit | null>;
}

const WAL_CHECKPOINT_THRESHOLD = 200;

// 进程级工作区互斥队列，避免并发写入导致父提交指针断链
const workspaceLockQueues = new Map<string, Promise<unknown>>();

function isValidCommitId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

function isValidBlobHash(hash: string): boolean {
  return /^[a-f0-9]{64}$/i.test(hash);
}

async function safeStat(filePath: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const st = await fs.stat(filePath);
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

async function atomicWriteText(filePath: string, body: string): Promise<void> {
  const tmp = `${filePath}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fs.writeFile(tmp, body, 'utf-8');
  await fs.rename(tmp, filePath);
}

async function readByteSlice(filePath: string, offset: number, length: number): Promise<string | null> {
  if (length <= 0) return '';
  let fh: fs.FileHandle;
  try {
    fh = await fs.open(filePath, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  try {
    const buf = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
      const { bytesRead } = await fh.read(buf, totalRead, length - totalRead, offset + totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    if (totalRead === 0) return null;
    return buf.subarray(0, totalRead).toString('utf-8');
  } finally {
    await fh.close();
  }
}

export class HistoryStore {
  readonly rootDir: string;
  private readonly historyDir: string;
  private readonly legacyBlobsDir: string;
  private readonly legacyCommitsDir: string;
  private readonly blobsPackPath: string;
  private readonly blobsIdxPath: string;
  private readonly commitsIdxPath: string;
  private readonly headPath: string;
  private readonly headWalPath: string;
  private readonly logPath: string;

  private blobIndexCache: BlobIndexCache | null = null;
  private commitIndexCache: CommitIndexCache | null = null;
  private headCache: HeadCacheState | null = null;
  private dirsEnsured = false;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    this.historyDir = path.join(this.rootDir, '.markloom', 'history');
    this.legacyBlobsDir = path.join(this.historyDir, 'blobs');
    this.legacyCommitsDir = path.join(this.historyDir, 'commits');
    this.blobsPackPath = path.join(this.historyDir, 'blobs.pack');
    this.blobsIdxPath = path.join(this.historyDir, 'blobs.idx.jsonl');
    this.commitsIdxPath = path.join(this.historyDir, 'commits.idx.jsonl');
    this.headPath = path.join(this.historyDir, 'head.json');
    this.headWalPath = path.join(this.historyDir, 'head.wal.jsonl');
    this.logPath = path.join(this.historyDir, 'log.jsonl');
  }

  /**
   * 在同一工作区的串行锁中执行写入和历史提交操作，防止并发覆盖与断链。
   */
  runExclusive<T>(fn: (tx: HistoryTransaction) => Promise<T>): Promise<T> {
    const key = process.platform === 'win32' ? this.rootDir.toLowerCase() : this.rootDir;
    const prev = workspaceLockQueues.get(key) ?? Promise.resolve();
    const tx: HistoryTransaction = {
      recordFileChanges: (input) => this.recordFileChangesLocked(input),
    };
    const task = prev.catch(() => undefined).then(() => fn(tx));
    const tail = task.then(
      () => undefined,
      () => undefined
    );
    workspaceLockQueues.set(key, tail);
    return task;
  }

  private async ensureHistoryDir(): Promise<void> {
    if (this.dirsEnsured) return;
    await fs.mkdir(this.historyDir, { recursive: true });
    this.dirsEnsured = true;
  }

  private legacyBlobPath(hash: string): string {
    if (!isValidBlobHash(hash)) {
      throw new Error(`非法的 Blob 哈希: ${hash}`);
    }
    return path.join(this.legacyBlobsDir, `${hash.toLowerCase()}.md`);
  }

  private legacyCommitPath(id: string): string {
    if (!isValidCommitId(id)) {
      throw new Error(`非法的提交 ID: ${id}`);
    }
    return path.join(this.legacyCommitsDir, `${id}.json`);
  }

  private async ensureBlobIndex(): Promise<BlobIndexCache> {
    await this.ensureHistoryDir();
    const [idxStat, packStat] = await Promise.all([
      safeStat(this.blobsIdxPath),
      safeStat(this.blobsPackPath),
    ]);
    const idxSize = idxStat?.size ?? 0;
    const idxMtimeMs = idxStat?.mtimeMs ?? 0;
    const packSize = packStat?.size ?? 0;

    if (
      this.blobIndexCache &&
      this.blobIndexCache.idxSize === idxSize &&
      this.blobIndexCache.idxMtimeMs === idxMtimeMs &&
      this.blobIndexCache.packSize === packSize
    ) {
      return this.blobIndexCache;
    }

    const map = new Map<string, OffsetEntry>();
    if (idxStat && idxStat.size > 0) {
      const raw = await fs.readFile(this.blobsIdxPath, 'utf-8');
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(' ');
        if (parts.length !== 3) continue;
        const hash = parts[0].toLowerCase();
        const offset = Number(parts[1]);
        const length = Number(parts[2]);
        if (Number.isFinite(offset) && Number.isFinite(length)) {
          map.set(hash, { offset, length });
        }
      }
    }

    this.blobIndexCache = { idxSize, idxMtimeMs, packSize, map };
    return this.blobIndexCache;
  }

  private async writeBlobLocked(content: string): Promise<{ hash: string; size: number }> {
    const hash = computeContentHash(content);
    const buf = Buffer.from(content, 'utf-8');
    const cache = await this.ensureBlobIndex();

    if (cache.map.has(hash)) {
      return { hash, size: buf.length };
    }

    // 兼容老仓库散文件：若老 blobs/<hash>.md 已存在则不重复写入 pack，只记录或直接复用
    const legacyExists = await safeStat(this.legacyBlobPath(hash));
    if (legacyExists) {
      return { hash, size: buf.length };
    }

    const offset = cache.packSize;
    await fs.appendFile(this.blobsPackPath, buf);
    const idxLine = `${hash} ${offset} ${buf.length}\n`;
    await fs.appendFile(this.blobsIdxPath, idxLine, 'utf-8');

    const newIdxStat = await safeStat(this.blobsIdxPath);
    cache.map.set(hash, { offset, length: buf.length });
    cache.packSize = offset + buf.length;
    cache.idxSize = newIdxStat?.size ?? cache.idxSize + Buffer.byteLength(idxLine, 'utf-8');
    cache.idxMtimeMs = newIdxStat?.mtimeMs ?? cache.idxMtimeMs;

    return { hash, size: buf.length };
  }

  private async readBlob(hash: string | null): Promise<string | null> {
    if (!hash) return null;
    const normalized = hash.toLowerCase();
    const cache = await this.ensureBlobIndex();
    const entry = cache.map.get(normalized);
    if (entry) {
      const fromPack = await readByteSlice(this.blobsPackPath, entry.offset, entry.length);
      if (fromPack !== null) return fromPack;
    }

    // 向后兼容旧版散文件 blobs/<hash>.md
    try {
      return await fs.readFile(this.legacyBlobPath(normalized), 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  private async rebuildCommitIndexFromLogLocked(): Promise<CommitIndexCache> {
    const map = new Map<string, OffsetEntry>();
    const logStat = await safeStat(this.logPath);
    if (!logStat || logStat.size === 0) {
      await atomicWriteText(this.commitsIdxPath, '');
      const st = await safeStat(this.commitsIdxPath);
      this.commitIndexCache = {
        idxSize: st?.size ?? 0,
        idxMtimeMs: st?.mtimeMs ?? 0,
        logSize: 0,
        map,
      };
      return this.commitIndexCache;
    }

    const buf = await fs.readFile(this.logPath);
    const idxLines: string[] = [];
    let start = 0;

    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0x0a) {
        const lineLenWithNl = i - start + 1;
        if (i > start) {
          const lineStr = buf.subarray(start, i).toString('utf-8').replace(/\r$/, '');
          if (lineStr.trim()) {
            const parsed = JSON.parse(lineStr) as DocCommit;
            map.set(parsed.id, { offset: start, length: lineLenWithNl });
            idxLines.push(`${parsed.id} ${start} ${lineLenWithNl}`);
          }
        }
        start = i + 1;
      }
    }

    if (start < buf.length) {
      const lineLen = buf.length - start;
      const lineStr = buf.subarray(start).toString('utf-8').replace(/\r$/, '');
      if (lineStr.trim()) {
        const parsed = JSON.parse(lineStr) as DocCommit;
        map.set(parsed.id, { offset: start, length: lineLen });
        idxLines.push(`${parsed.id} ${start} ${lineLen}`);
      }
    }

    const body = idxLines.length > 0 ? `${idxLines.join('\n')}\n` : '';
    await atomicWriteText(this.commitsIdxPath, body);
    const st = await safeStat(this.commitsIdxPath);
    this.commitIndexCache = {
      idxSize: st?.size ?? 0,
      idxMtimeMs: st?.mtimeMs ?? 0,
      logSize: buf.length,
      map,
    };
    return this.commitIndexCache;
  }

  private async ensureCommitIndex(): Promise<CommitIndexCache> {
    await this.ensureHistoryDir();
    const [idxStat, logStat] = await Promise.all([
      safeStat(this.commitsIdxPath),
      safeStat(this.logPath),
    ]);
    const idxSize = idxStat?.size ?? 0;
    const idxMtimeMs = idxStat?.mtimeMs ?? 0;
    const logSize = logStat?.size ?? 0;

    if (
      this.commitIndexCache &&
      this.commitIndexCache.idxSize === idxSize &&
      this.commitIndexCache.idxMtimeMs === idxMtimeMs &&
      this.commitIndexCache.logSize === logSize
    ) {
      return this.commitIndexCache;
    }

    // 若 log.jsonl 非空但 commits.idx.jsonl 缺失（例如老仓库仅迁移了 log.jsonl），自动重建偏移索引
    if (!idxStat && logSize > 0) {
      return this.rebuildCommitIndexFromLogLocked();
    }

    const map = new Map<string, OffsetEntry>();
    if (idxStat && idxStat.size > 0) {
      const raw = await fs.readFile(this.commitsIdxPath, 'utf-8');
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(' ');
        if (parts.length !== 3) continue;
        const offset = Number(parts[1]);
        const length = Number(parts[2]);
        if (Number.isFinite(offset) && Number.isFinite(length)) {
          map.set(parts[0], { offset, length });
        }
      }
    }

    // 若只读到空索引但 log.jsonl 实际有数据，从 log 重建索引
    if (map.size === 0 && logSize > 0) {
      return this.rebuildCommitIndexFromLogLocked();
    }

    this.commitIndexCache = { idxSize, idxMtimeMs, logSize, map };
    return this.commitIndexCache;
  }

  private async appendCommitToLogLocked(commit: DocCommit): Promise<void> {
    const cache = await this.ensureCommitIndex();
    const offset = cache.logSize;
    const lineBuf = Buffer.from(`${JSON.stringify(commit)}\n`, 'utf-8');
    await fs.appendFile(this.logPath, lineBuf);

    const idxLine = `${commit.id} ${offset} ${lineBuf.length}\n`;
    await fs.appendFile(this.commitsIdxPath, idxLine, 'utf-8');

    const newIdxStat = await safeStat(this.commitsIdxPath);
    cache.map.set(commit.id, { offset, length: lineBuf.length });
    cache.logSize = offset + lineBuf.length;
    cache.idxSize = newIdxStat?.size ?? cache.idxSize + Buffer.byteLength(idxLine, 'utf-8');
    cache.idxMtimeMs = newIdxStat?.mtimeMs ?? cache.idxMtimeMs;
  }

  private async readCommitRaw(commitId: string): Promise<DocCommit | null> {
    if (!isValidCommitId(commitId)) return null;
    const cache = await this.ensureCommitIndex();
    const entry = cache.map.get(commitId);
    if (entry) {
      const slice = await readByteSlice(this.logPath, entry.offset, entry.length);
      if (slice && slice.trim()) {
        return JSON.parse(slice.trim()) as DocCommit;
      }
    }

    // 向后兼容旧版散文件 commits/<id>.json
    try {
      const raw = await fs.readFile(this.legacyCommitPath(commitId), 'utf-8');
      return JSON.parse(raw) as DocCommit;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  private async loadHeadState(): Promise<HistoryHeadState | null> {
    const [headStat, walStat] = await Promise.all([
      safeStat(this.headPath),
      safeStat(this.headWalPath),
    ]);
    if (!headStat) return null;

    const walSize = walStat?.size ?? 0;
    const walMtimeMs = walStat?.mtimeMs ?? 0;

    if (
      this.headCache &&
      this.headCache.headSize === headStat.size &&
      this.headCache.headMtimeMs === headStat.mtimeMs &&
      this.headCache.walSize === walSize &&
      this.headCache.walMtimeMs === walMtimeMs
    ) {
      return this.headCache.state;
    }

    const rawHead = await fs.readFile(this.headPath, 'utf-8');
    const parsedHead = JSON.parse(rawHead) as Partial<HistoryHeadState>;
    const state: HistoryHeadState = {
      headCommitId: parsedHead.headCommitId ?? null,
      commitCount: typeof parsedHead.commitCount === 'number' ? parsedHead.commitCount : -1,
      updatedAt: parsedHead.updatedAt ?? new Date().toISOString(),
      tree: { ...(parsedHead.tree ?? {}) },
    };

    let walLines = 0;
    if (walStat && walStat.size > 0) {
      const rawWal = await fs.readFile(this.headWalPath, 'utf-8');
      for (const line of rawWal.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const entry = JSON.parse(trimmed) as HeadWalEntry;
        state.headCommitId = entry.headCommitId;
        state.commitCount = entry.commitCount;
        state.updatedAt = entry.updatedAt;
        if (entry.upserts) {
          for (const [k, v] of Object.entries(entry.upserts)) {
            state.tree[k] = v;
          }
        }
        if (entry.deletes) {
          for (const k of entry.deletes) {
            delete state.tree[k];
          }
        }
        walLines++;
      }
    }

    this.headCache = {
      headSize: headStat.size,
      headMtimeMs: headStat.mtimeMs,
      walSize,
      walMtimeMs,
      walLines,
      state,
    };
    return state;
  }

  private async writeHeadCheckpointLocked(state: HistoryHeadState): Promise<void> {
    await atomicWriteText(this.headPath, JSON.stringify(state));
    await atomicWriteText(this.headWalPath, '');
    const [headStat, walStat] = await Promise.all([
      safeStat(this.headPath),
      safeStat(this.headWalPath),
    ]);
    this.headCache = {
      headSize: headStat?.size ?? 0,
      headMtimeMs: headStat?.mtimeMs ?? 0,
      walSize: walStat?.size ?? 0,
      walMtimeMs: walStat?.mtimeMs ?? 0,
      walLines: 0,
      state: {
        ...state,
        tree: { ...state.tree },
      },
    };
  }

  private async appendHeadWalLocked(
    nextHead: HistoryHeadState,
    upserts: Record<string, { hash: string; size: number }>,
    deletes: string[]
  ): Promise<void> {
    const cache = this.headCache;
    if (!cache || cache.walLines + 1 >= WAL_CHECKPOINT_THRESHOLD) {
      await this.writeHeadCheckpointLocked(nextHead);
      return;
    }

    const entry: HeadWalEntry = {
      headCommitId: nextHead.headCommitId,
      commitCount: nextHead.commitCount,
      updatedAt: nextHead.updatedAt,
      upserts: Object.keys(upserts).length > 0 ? upserts : undefined,
      deletes: deletes.length > 0 ? deletes : undefined,
    };

    const walLine = `${JSON.stringify(entry)}\n`;
    await fs.appendFile(this.headWalPath, walLine, 'utf-8');
    const walStat = await safeStat(this.headWalPath);

    cache.state = nextHead;
    cache.walLines += 1;
    cache.walSize = walStat?.size ?? cache.walSize + Buffer.byteLength(walLine, 'utf-8');
    cache.walMtimeMs = walStat?.mtimeMs ?? cache.walMtimeMs;
  }

  private async walkWorkspaceMarkdown(
    dirAbs: string,
    prefixPosix: string,
    acc: Map<string, string>
  ): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dirAbs, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }

    for (const entry of entries) {
      if (IGNORED_DIR_NAMES.has(entry.name)) continue;
      const nextPosix = prefixPosix ? `${prefixPosix}/${entry.name}` : entry.name;
      const nextAbs = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        await this.walkWorkspaceMarkdown(nextAbs, nextPosix, acc);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const content = await fs.readFile(nextAbs, 'utf-8');
        acc.set(nextPosix, content);
      }
    }
  }

  private async ensureLogIndexLocked(head: HistoryHeadState): Promise<HistoryHeadState> {
    const logStat = await safeStat(this.logPath);
    if (logStat && head.commitCount >= 0) {
      return head;
    }

    if (logStat && head.commitCount < 0) {
      const idxCache = await this.rebuildCommitIndexFromLogLocked();
      const updatedHead: HistoryHeadState = {
        ...head,
        commitCount: idxCache.map.size,
      };
      await this.writeHeadCheckpointLocked(updatedHead);
      return updatedHead;
    }

    // 迁移老版本散文件仓库 commits/<id>.json -> log.jsonl + commits.idx.jsonl
    const orderedRev: DocCommit[] = [];
    const visited = new Set<string>();
    let cursor = head.headCommitId;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      let commit: DocCommit | null = null;
      try {
        const raw = await fs.readFile(this.legacyCommitPath(cursor), 'utf-8');
        commit = JSON.parse(raw) as DocCommit;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      if (!commit) break;
      orderedRev.push(commit);
      cursor = commit.parentId;
    }
    orderedRev.reverse();

    const body =
      orderedRev.length > 0 ? `${orderedRev.map((c) => JSON.stringify(c)).join('\n')}\n` : '';
    await atomicWriteText(this.logPath, body);
    await this.rebuildCommitIndexFromLogLocked();

    const updatedHead: HistoryHeadState = {
      ...head,
      commitCount: orderedRev.length,
    };
    await this.writeHeadCheckpointLocked(updatedHead);
    return updatedHead;
  }

  private async ensureBaselineLocked(): Promise<HistoryHeadState> {
    await this.ensureHistoryDir();
    const existing = await this.loadHeadState();
    if (existing) {
      return this.ensureLogIndexLocked(existing);
    }

    const files = new Map<string, string>();
    await this.walkWorkspaceMarkdown(this.rootDir, '', files);

    const sortedPaths = Array.from(files.keys()).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    const tree: Record<string, { hash: string; size: number }> = {};
    const changes: CommitFileChange[] = [];

    for (const relPath of sortedPaths) {
      const content = files.get(relPath) ?? '';
      const blob = await this.writeBlobLocked(content);
      tree[relPath] = blob;
      const diff = computeLineDiff('', content);
      changes.push({
        path: relPath,
        action: 'create',
        beforeHash: null,
        afterHash: blob.hash,
        addedCount: diff.addedCount,
        removedCount: diff.removedCount,
      });
    }

    const now = new Date().toISOString();
    if (changes.length === 0) {
      const emptyHead: HistoryHeadState = {
        headCommitId: null,
        commitCount: 0,
        updatedAt: now,
        tree: {},
      };
      await atomicWriteText(this.logPath, '');
      await atomicWriteText(this.commitsIdxPath, '');
      await this.writeHeadCheckpointLocked(emptyHead);
      return emptyHead;
    }

    const commitId = `cmt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const shortId = crypto
      .createHash('sha256')
      .update(`${commitId}:${now}:${changes.length}`, 'utf-8')
      .digest('hex')
      .slice(0, 7);

    const initCommit: DocCommit = {
      id: commitId,
      shortId,
      parentId: null,
      message: `初始化工作区文档基线（收录 ${changes.length} 篇现有文档）`,
      author: { id: 'system', name: 'MarkLoom', type: 'system' },
      source: 'system',
      createdAt: now,
      changes,
    };

    await this.appendCommitToLogLocked(initCommit);
    const head: HistoryHeadState = {
      headCommitId: commitId,
      commitCount: 1,
      updatedAt: now,
      tree,
    };
    await this.writeHeadCheckpointLocked(head);
    return head;
  }

  async ensureBaseline(): Promise<HistoryHeadState> {
    return this.runExclusive(() => this.ensureBaselineLocked());
  }

  private async recordFileChangesLocked(input: {
    changes: RecordChangeInput[];
    message: string;
    author: CommitActor;
    source: CommitSource;
    reviewedBy?: { id: string; name: string };
    proposalId?: string;
  }): Promise<DocCommit | null> {
    const head = await this.ensureBaselineLocked();
    const nextTree: Record<string, { hash: string; size: number }> = { ...head.tree };
    const upserts: Record<string, { hash: string; size: number }> = {};
    const deletes: string[] = [];
    const commitChanges: CommitFileChange[] = [];

    for (const item of input.changes) {
      const { relPosix } = resolveSafePath(this.rootDir, item.path);
      const beforeHashFromTree = head.tree[relPosix]?.hash ?? null;
      const beforeContent =
        item.beforeContent !== undefined
          ? item.beforeContent
          : await this.readBlob(beforeHashFromTree);

      const beforeHash = beforeContent !== null ? computeContentHash(beforeContent) : null;
      const afterHash = item.afterContent !== null ? computeContentHash(item.afterContent) : null;

      if (beforeHash === afterHash && beforeHashFromTree === afterHash) {
        continue;
      }

      if (beforeContent !== null && beforeHash) {
        await this.writeBlobLocked(beforeContent);
      }
      if (item.afterContent !== null) {
        const blob = await this.writeBlobLocked(item.afterContent);
        nextTree[relPosix] = blob;
        upserts[relPosix] = blob;
      } else {
        delete nextTree[relPosix];
        deletes.push(relPosix);
      }

      const diff = computeLineDiff(beforeContent ?? '', item.afterContent ?? '');
      const action: CommitFileChange['action'] =
        beforeHash === null ? 'create' : afterHash === null ? 'delete' : 'update';

      commitChanges.push({
        path: relPosix,
        action,
        beforeHash,
        afterHash,
        addedCount: diff.addedCount,
        removedCount: diff.removedCount,
      });
    }

    if (commitChanges.length === 0) {
      return null;
    }

    const now = new Date().toISOString();
    const commitId = `cmt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const shortId = crypto
      .createHash('sha256')
      .update(`${commitId}:${now}:${input.author.id}:${commitChanges.map((c) => c.path).join(',')}`, 'utf-8')
      .digest('hex')
      .slice(0, 7);

    const commit: DocCommit = {
      id: commitId,
      shortId,
      parentId: head.headCommitId,
      message: input.message.trim() || '更新工作区文档',
      author: {
        id: input.author.id.trim() || 'unknown',
        name: input.author.name.trim() || '未知作者',
        type: input.author.type,
      },
      reviewedBy: input.reviewedBy,
      source: input.source,
      proposalId: input.proposalId,
      createdAt: now,
      changes: commitChanges,
    };

    await this.appendCommitToLogLocked(commit);
    await this.appendHeadWalLocked(
      {
        headCommitId: commitId,
        commitCount: (head.commitCount >= 0 ? head.commitCount : 0) + 1,
        updatedAt: now,
        tree: nextTree,
      },
      upserts,
      deletes
    );

    return commit;
  }

  async recordFileChanges(input: {
    changes: RecordChangeInput[];
    message: string;
    author: CommitActor;
    source: CommitSource;
    reviewedBy?: { id: string; name: string };
    proposalId?: string;
  }): Promise<DocCommit | null> {
    return this.runExclusive(() => this.recordFileChangesLocked(input));
  }

  async getHeadCommitId(): Promise<string | null> {
    const head = await this.ensureBaseline();
    return head.headCommitId;
  }

  async getCommitCount(): Promise<number> {
    const head = await this.ensureBaseline();
    return Math.max(0, head.commitCount);
  }

  private parseByteCursor(cursor?: string): number | null {
    if (!cursor?.trim()) return null;
    const match = /^off_(\d+)$/.exec(cursor.trim());
    if (!match) {
      throw new Error('非法的历史提交分页游标');
    }
    return Number(match[1]);
  }

  /**
   * 从 log.jsonl 尾部按 64KB 字节块倒序扫描，避免单文件转字符串截断 UTF-8 多字节字符。
   */
  private async readLogReverse(
    endByteOffset: number | null,
    visitor: (commit: DocCommit, lineStartOffset: number) => boolean
  ): Promise<void> {
    const CHUNK_SIZE = 64 * 1024;
    let fh: fs.FileHandle;
    try {
      fh = await fs.open(this.logPath, 'r');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }

    try {
      const stat = await fh.stat();
      let pos =
        endByteOffset === null
          ? stat.size
          : Math.max(0, Math.min(stat.size, endByteOffset));
      let trailing = Buffer.alloc(0);

      while (pos > 0 || trailing.length > 0) {
        let chunkStart = pos;
        let combined = trailing;

        if (pos > 0) {
          chunkStart = Math.max(0, pos - CHUNK_SIZE);
          const readLen = pos - chunkStart;
          const buf = Buffer.allocUnsafe(readLen);
          let totalRead = 0;
          while (totalRead < readLen) {
            const { bytesRead } = await fh.read(
              buf,
              totalRead,
              readLen - totalRead,
              chunkStart + totalRead
            );
            if (bytesRead === 0) break;
            totalRead += bytesRead;
          }
          const chunk = totalRead === readLen ? buf : buf.subarray(0, totalRead);
          combined = trailing.length > 0 ? Buffer.concat([chunk, trailing]) : chunk;
        }

        let lineEnd = combined.length;
        let stop = false;

        while (true) {
          const nlIdx = combined.lastIndexOf(0x0a, lineEnd - 1);
          if (nlIdx === -1) {
            if (chunkStart === 0) {
              if (lineEnd > 0) {
                const lineStr = combined
                  .subarray(0, lineEnd)
                  .toString('utf-8')
                  .replace(/\r$/, '');
                if (lineStr.trim()) {
                  const keepGoing = visitor(JSON.parse(lineStr) as DocCommit, 0);
                  if (!keepGoing) stop = true;
                }
              }
              trailing = Buffer.alloc(0);
            } else {
              trailing = Buffer.from(combined.subarray(0, lineEnd));
            }
            break;
          }

          const startInBuf = nlIdx + 1;
          if (startInBuf < lineEnd) {
            const lineStr = combined
              .subarray(startInBuf, lineEnd)
              .toString('utf-8')
              .replace(/\r$/, '');
            if (lineStr.trim()) {
              const keepGoing = visitor(
                JSON.parse(lineStr) as DocCommit,
                chunkStart + startInBuf
              );
              if (!keepGoing) {
                stop = true;
                break;
              }
            }
          }

          lineEnd = nlIdx;
          if (lineEnd === 0) {
            trailing = Buffer.alloc(0);
            break;
          }
        }

        pos = chunkStart;
        if (stop || (pos === 0 && trailing.length === 0)) {
          break;
        }
      }
    } finally {
      await fh.close();
    }
  }

  async listCommitsPage(options: {
    limit?: number;
    cursor?: string;
    authorType?: CommitAuthorType;
    authorName?: string;
    path?: string;
  } = {}): Promise<CommitPageResult> {
    const head = await this.ensureBaseline();
    const limit = Math.max(1, Math.min(options.limit ?? 30, 200));
    const endOffset = this.parseByteCursor(options.cursor);
    const authorFilter = options.authorName?.trim().toLowerCase() ?? '';
    const pathFilter = options.path?.trim().replace(/\\/g, '/').toLowerCase() ?? '';

    const matched: Array<{ commit: DocCommit; lineStartOffset: number }> = [];

    await this.readLogReverse(endOffset, (commit, lineStartOffset) => {
      const matchType = !options.authorType || commit.author.type === options.authorType;
      const matchAuthor =
        !authorFilter ||
        commit.author.name.toLowerCase().includes(authorFilter) ||
        commit.author.id.toLowerCase().includes(authorFilter);
      const matchPath =
        !pathFilter || commit.changes.some((c) => c.path.toLowerCase().includes(pathFilter));

      if (matchType && matchAuthor && matchPath) {
        matched.push({ commit, lineStartOffset });
        if (matched.length >= limit + 1) {
          return false;
        }
      }
      return true;
    });

    const hasMore = matched.length > limit;
    const pageEntries = matched.slice(0, limit);
    const lastEntry = pageEntries[pageEntries.length - 1];
    const nextCursor = hasMore && lastEntry ? `off_${lastEntry.lineStartOffset}` : null;

    return {
      commits: pageEntries.map((entry) => entry.commit),
      totalCount: Math.max(0, head.commitCount),
      nextCursor,
      hasMore,
    };
  }

  async listCommits(options: {
    limit?: number;
    cursor?: string;
    authorType?: CommitAuthorType;
    authorName?: string;
    path?: string;
  } = {}): Promise<DocCommit[]> {
    const page = await this.listCommitsPage(options);
    return page.commits;
  }

  async getCommitDetail(commitId: string): Promise<CommitDetail | null> {
    const commit = await this.runExclusive(async () => {
      await this.ensureBaselineLocked();
      return this.readCommitRaw(commitId);
    });
    if (!commit) return null;

    const fileDiffs: CommitDetail['fileDiffs'] = [];
    for (const change of commit.changes) {
      const [beforeText, afterText] = await Promise.all([
        this.readBlob(change.beforeHash),
        this.readBlob(change.afterHash),
      ]);
      fileDiffs.push({
        ...change,
        diff: computeLineDiff(beforeText ?? '', afterText ?? ''),
      });
    }

    return {
      ...commit,
      fileDiffs,
    };
  }

  async rollbackCommit(
    commitId: string,
    options: { mode?: 'before' | 'to'; actor: CommitActor; note?: string }
  ): Promise<DocCommit> {
    const mode = options.mode ?? 'before';
    return this.runExclusive(async () => {
      await this.ensureBaselineLocked();
      const target = await this.readCommitRaw(commitId);
      if (!target) {
        throw new Error(`未找到提交记录: ${commitId}`);
      }

      const recordInputs: RecordChangeInput[] = [];
      for (const change of target.changes) {
        const { absPath, relPosix } = resolveSafePath(this.rootDir, change.path);
        const targetHash = mode === 'before' ? change.beforeHash : change.afterHash;

        let currentDisk: string | null = null;
        try {
          currentDisk = await fs.readFile(absPath, 'utf-8');
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw err;
          }
        }

        if (targetHash === null) {
          if (currentDisk !== null) {
            await fs.unlink(absPath);
            recordInputs.push({
              path: relPosix,
              beforeContent: currentDisk,
              afterContent: null,
            });
          }
        } else {
          const targetContent = await this.readBlob(targetHash);
          if (targetContent === null) {
            throw new Error(`历史快照缺失，无法回滚文件: ${relPosix} (${targetHash.slice(0, 7)})`);
          }
          if (currentDisk !== targetContent) {
            await fs.mkdir(path.dirname(absPath), { recursive: true });
            await fs.writeFile(absPath, targetContent, 'utf-8');
            recordInputs.push({
              path: relPosix,
              beforeContent: currentDisk,
              afterContent: targetContent,
            });
          }
        }
      }

      const actionLabel = mode === 'before' ? '撤销提交' : '恢复至版本';
      const defaultMsg = `${actionLabel} ${target.shortId}（${target.message}）`;
      const commit = await this.recordFileChangesLocked({
        changes: recordInputs,
        message: options.note?.trim() ? `${defaultMsg}：${options.note.trim()}` : defaultMsg,
        author: options.actor,
        source: 'rollback',
      });

      if (!commit) {
        throw new Error('当前磁盘文档已与回滚目标状态一致，无需重复回滚');
      }
      return commit;
    });
  }

  private async scanExternalChangesLocked(): Promise<{
    items: ExternalChangeItem[];
    recordInputs: RecordChangeInput[];
  }> {
    const head = await this.ensureBaselineLocked();
    const diskFiles = new Map<string, string>();
    await this.walkWorkspaceMarkdown(this.rootDir, '', diskFiles);

    const allPaths = Array.from(
      new Set([...Object.keys(head.tree), ...Array.from(diskFiles.keys())])
    ).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

    const items: ExternalChangeItem[] = [];
    const recordInputs: RecordChangeInput[] = [];

    for (const relPath of allPaths) {
      const headEntry = head.tree[relPath] ?? null;
      const diskContent = diskFiles.get(relPath) ?? null;
      const diskHash = diskContent !== null ? computeContentHash(diskContent) : null;

      if ((headEntry?.hash ?? null) === diskHash) {
        continue;
      }

      const beforeContent = await this.readBlob(headEntry?.hash ?? null);
      const diff = computeLineDiff(beforeContent ?? '', diskContent ?? '');
      const action: CommitFileChange['action'] =
        headEntry === null ? 'create' : diskHash === null ? 'delete' : 'update';

      items.push({
        path: relPath,
        action,
        beforeHash: headEntry?.hash ?? null,
        afterHash: diskHash,
        addedCount: diff.addedCount,
        removedCount: diff.removedCount,
        diff,
      });

      recordInputs.push({
        path: relPath,
        beforeContent: beforeContent ?? null,
        afterContent: diskContent,
      });
    }

    return { items, recordInputs };
  }

  async scanExternalChanges(): Promise<ExternalChangeItem[]> {
    return this.runExclusive(async () => {
      const { items } = await this.scanExternalChangesLocked();
      return items;
    });
  }

  async archiveExternalChanges(input: {
    actor: CommitActor;
    message?: string;
    source?: CommitSource;
  }): Promise<DocCommit | null> {
    return this.runExclusive(async () => {
      const { recordInputs } = await this.scanExternalChangesLocked();
      if (recordInputs.length === 0) {
        return null;
      }
      return this.recordFileChangesLocked({
        changes: recordInputs,
        message:
          input.message?.trim() ||
          `归档外部文件改动（共 ${recordInputs.length} 篇）`,
        author: input.actor,
        source: input.source ?? 'external_scan',
      });
    });
  }
}
