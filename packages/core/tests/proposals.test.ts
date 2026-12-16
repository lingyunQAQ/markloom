import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProposalStore } from '../src/proposals.js';
import { Vault } from '../src/vault.js';

describe('ProposalStore', () => {
  let tmpDir: string;
  let vault: Vault;
  let store: ProposalStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'markloom-prop-'));
    vault = new Vault(tmpDir);
    store = new ProposalStore(vault);
    await vault.writeNote('doc.md', '# 主文档\n\n## 待整理\n\n原始内容\n');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('creates a section patch proposal and only writes disk after approval', async () => {
    const proposal = await store.createProposal({
      targetPath: 'doc.md',
      operation: 'patch_section',
      sectionHeading: '待整理',
      content: 'Agent 整理后的清晰内容',
      author: 'inbox-organizer',
      reason: '整理碎片记录',
    });

    expect(proposal.status).toBe('pending');
    expect(proposal.diff.addedCount).toBeGreaterThan(0);

    // 审批前原文件不能被修改
    const beforeApprove = await vault.readRaw('doc.md');
    expect(beforeApprove).toContain('原始内容');

    const approved = await store.approveProposal(proposal.id);
    expect(approved.status).toBe('approved');

    const afterApprove = await vault.readRaw('doc.md');
    expect(afterApprove).toContain('Agent 整理后的清晰内容');
    expect(afterApprove).not.toContain('原始内容');
  });

  it('rejects a proposal without touching original file', async () => {
    const proposal = await store.createProposal({
      targetPath: 'doc.md',
      operation: 'update',
      content: '# 被完全替换的内容',
      reason: '测试拒绝流程',
    });

    const rejected = await store.rejectProposal(proposal.id, '不需要整篇覆盖');
    expect(rejected.status).toBe('rejected');
    expect(rejected.resolutionNote).toBe('不需要整篇覆盖');

    const diskContent = await vault.readRaw('doc.md');
    expect(diskContent).toContain('# 主文档');
  });
});
