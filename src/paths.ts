import os from 'node:os';
import path from 'node:path';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';

export function cacheDir(): string {
  return process.env.BOOKFIND_CACHE ?? path.join(os.homedir(), '.cache', 'cli-book-finder');
}
export function stateDir(): string {
  return process.env.BOOKFIND_STATE ?? path.join(os.homedir(), '.local', 'state', 'cli-book-finder');
}
export async function ensureDir(p: string): Promise<string> {
  await mkdir(p, { recursive: true });
  return p;
}
/** Sweep stale temp dirs left behind by interrupted downloads. */
export async function sweepStaleTmp(parent: string, maxAgeMs = 24 * 3600_000): Promise<void> {
  try {
    const entries = await readdir(parent);
    for (const e of entries) {
      if (!e.startsWith('.tmp-')) continue;
      const p = path.join(parent, e);
      const s = await stat(p);
      if (Date.now() - s.mtimeMs > maxAgeMs) await rm(p, { recursive: true, force: true });
    }
  } catch {
    /* non-fatal */
  }
}
