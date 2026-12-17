import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
  createdAt: string;
}

interface StoredUser extends PublicUser {
  salt: string;
  passwordHash: string;
}

interface UsersFile {
  users: StoredUser[];
}

interface TokenPayload {
  sub: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
  iat: number;
  exp: number;
}

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function toPublicUser(u: StoredUser): PublicUser {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    isAdmin: u.isAdmin,
    createdAt: u.createdAt,
  };
}

function hashPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString('hex');
}

export class AuthManager {
  private readonly hubDataDir: string;
  private readonly usersPath: string;
  private readonly secretPath: string;
  private cachedSecret: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(hubDataDir: string) {
    this.hubDataDir = path.resolve(hubDataDir);
    this.usersPath = path.join(this.hubDataDir, 'users.json');
    this.secretPath = path.join(this.hubDataDir, 'secret.key');
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(fn);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async getSigningSecret(): Promise<string> {
    const envSecret = process.env.MARKLOOM_AUTH_SECRET?.trim();
    if (envSecret && envSecret.length >= 16) {
      return envSecret;
    }
    if (this.cachedSecret) {
      return this.cachedSecret;
    }
    try {
      const existing = (await fs.readFile(this.secretPath, 'utf-8')).trim();
      if (existing.length >= 32) {
        this.cachedSecret = existing;
        return existing;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }

    await fs.mkdir(this.hubDataDir, { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    await fs.writeFile(this.secretPath, generated, { encoding: 'utf-8', mode: 0o600 });
    this.cachedSecret = generated;
    return generated;
  }

  private async readUsers(): Promise<StoredUser[]> {
    try {
      const raw = await fs.readFile(this.usersPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<UsersFile>;
      return Array.isArray(parsed.users) ? parsed.users : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }

  private async writeUsers(users: StoredUser[]): Promise<void> {
    await fs.mkdir(this.hubDataDir, { recursive: true });
    await fs.writeFile(this.usersPath, JSON.stringify({ users }, null, 2), 'utf-8');
  }

  async hasAnyUser(): Promise<boolean> {
    const users = await this.readUsers();
    return users.length > 0;
  }

  async listUsers(): Promise<PublicUser[]> {
    const users = await this.readUsers();
    return users.map(toPublicUser);
  }

  async getUserById(id: string): Promise<PublicUser | null> {
    const users = await this.readUsers();
    const hit = users.find((u) => u.id === id);
    return hit ? toPublicUser(hit) : null;
  }

  async getUserByUsername(username: string): Promise<PublicUser | null> {
    const users = await this.readUsers();
    const clean = username.trim().toLowerCase();
    const hit = users.find((u) => u.username.toLowerCase() === clean);
    return hit ? toPublicUser(hit) : null;
  }

  async signToken(user: PublicUser): Promise<string> {
    const secret = await this.getSigningSecret();
    const now = Date.now();
    const payload: TokenPayload = {
      sub: user.id,
      username: user.username,
      displayName: user.displayName,
      isAdmin: user.isAdmin,
      iat: now,
      exp: now + TOKEN_TTL_MS,
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  async verifyToken(token: string): Promise<PublicUser | null> {
    const parts = token.trim().split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    if (!body || !sig) return null;

    const secret = await this.getSigningSecret();
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf-8');
    const expBuf = Buffer.from(expected, 'utf-8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as TokenPayload;
      if (!payload.sub || !payload.exp || Date.now() > payload.exp) {
        return null;
      }
      // 二次确认用户在本地表中存在
      return await this.getUserById(payload.sub);
    } catch {
      return null;
    }
  }

  async setupAdmin(input: {
    username: string;
    displayName?: string;
    password: string;
  }): Promise<{ user: PublicUser; token: string }> {
    return this.runExclusive(async () => {
      const existing = await this.readUsers();
      if (existing.length > 0) {
        throw new Error('服务器已完成初始化，请使用管理员账号登录');
      }
      const user = await this.insertUserLocked(existing, {
        username: input.username,
        displayName: input.displayName,
        password: input.password,
        isAdmin: true,
      });
      const token = await this.signToken(user);
      return { user, token };
    });
  }

  async createUser(input: {
    username: string;
    displayName?: string;
    password: string;
    isAdmin?: boolean;
  }): Promise<PublicUser> {
    return this.runExclusive(async () => {
      const existing = await this.readUsers();
      return this.insertUserLocked(existing, input);
    });
  }

  private async insertUserLocked(
    existing: StoredUser[],
    input: {
      username: string;
      displayName?: string;
      password: string;
      isAdmin?: boolean;
    }
  ): Promise<PublicUser> {
    const username = input.username.trim();
    if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(username)) {
      throw new Error('用户名仅支持 2-32 位字母、数字、下划线、点或短横线');
    }
    if (!input.password || input.password.length < 6) {
      throw new Error('密码长度至少为 6 位');
    }
    if (existing.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      throw new Error(`用户名已存在: ${username}`);
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(input.password, salt);
    const stored: StoredUser = {
      id: `usr_${crypto.randomBytes(5).toString('hex')}`,
      username,
      displayName: input.displayName?.trim() || username,
      isAdmin: Boolean(input.isAdmin),
      createdAt: new Date().toISOString(),
      salt,
      passwordHash,
    };

    existing.push(stored);
    await this.writeUsers(existing);
    return toPublicUser(stored);
  }

  async login(username: string, password: string): Promise<{ user: PublicUser; token: string }> {
    const users = await this.readUsers();
    const cleanName = username.trim().toLowerCase();
    const user = users.find((u) => u.username.toLowerCase() === cleanName);
    if (!user) {
      throw new Error('用户名或密码错误');
    }

    const computed = Buffer.from(hashPassword(password, user.salt), 'hex');
    const expected = Buffer.from(user.passwordHash, 'hex');
    if (computed.length !== expected.length || !crypto.timingSafeEqual(computed, expected)) {
      throw new Error('用户名或密码错误');
    }

    const pub = toPublicUser(user);
    const token = await this.signToken(pub);
    return { user: pub, token };
  }
}
