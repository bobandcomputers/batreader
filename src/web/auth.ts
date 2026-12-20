import { randomBytes, timingSafeEqual } from 'node:crypto';

export class DeviceAuth {
  readonly pairingCode = randomBytes(12).toString('base64url');
  private sessions = new Map<string, number>();
  private attempts = new Map<string, { count: number; until: number }>();

  pair(code: string, address: string): string | undefined {
    const now = Date.now();
    for (const [key, until] of this.sessions) if (until < now) this.sessions.delete(key);
    for (const [key, attempt] of this.attempts) if (attempt.until < now) this.attempts.delete(key);
    const attempt = this.attempts.get(address) ?? { count: 0, until: now + 60_000 };
    if (++attempt.count > 8 || this.sessions.size >= 256 || this.attempts.size >= 1024) return;
    this.attempts.set(address, attempt);
    const expected = Buffer.from(this.pairingCode);
    const actual = Buffer.from(code);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return;
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(token, now + 12 * 60 * 60_000);
    return token;
  }

  authorized(cookie: string = ''): boolean {
    const token = cookie.split(';').map(c => c.trim()).find(c => c.startsWith('batreader='))?.slice(10);
    if (!token) return false;
    const until = this.sessions.get(token);
    if (!until || until < Date.now()) { this.sessions.delete(token); return false; }
    return true;
  }

  revoke(cookie: string = ''): void {
    const token = cookie.split(';').map(c => c.trim()).find(c => c.startsWith('batreader='))?.slice(10);
    if (token) this.sessions.delete(token);
  }
}
