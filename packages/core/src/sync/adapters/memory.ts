import type { SyncAdapter, SyncProviderKind } from '../types.js';

export class MemorySyncAdapter implements SyncAdapter {
  readonly kind: SyncProviderKind = 'webdav';
  readonly name = 'Memory Adapter';
  private readonly files = new Map<string, string>();

  constructor(initialFiles: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initialFiles)) {
      this.files.set(k, v);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: 'MemorySyncAdapter 连接正常' };
  }

  async readFile(relPath: string): Promise<string | null> {
    return this.files.get(relPath) ?? null;
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    this.files.set(relPath, content);
  }

  async deleteFile(relPath: string): Promise<void> {
    this.files.delete(relPath);
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.files.entries());
  }
}
