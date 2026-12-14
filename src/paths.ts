import os from 'node:os';
import path from 'node:path';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';

export function cacheDir(): string {
  return process.env.BATREADER_CACHE ?? process.env.BOOKFIND_CACHE ?? path.join(os.homedir(), '.cache', 'batreader');
}
export function stateDir(): string {
  return process.env.BATREADER_STATE ?? process.env.BOOKFIND_STATE ?? path.join(os.homedir(), '.local', 'state', 'batreader');
}
export async function ensureDir(p: string): Promise<string> {
  await mkdir(p, { recursive: true });
  return p;
}

// the app started life as cli-book-finder; a fresh batreader install adopts
// the old dirs' data once — prefs, progress, vocabulary, dictionary cache and
// the saved book content all move, so a rename never costs a reading position
let migrated = false;
export async function migrateLegacyDirs(): Promise<void> {
  if (migrated || process.env.BATREADER_STATE || process.env.BATREADER_CACHE
    || process.env.BOOKFIND_STATE || process.env.BOOKFIND_CACHE) return; // env-pinned: never move data
  migrated = true;
  const home = os.homedir();
  const moves: Array<[string, string]> = [
    [path.join(home, '.local', 'state', 'cli-book-finder'), path.join(home, '.local', 'state', 'batreader')],
    [path.join(home, '.cache', 'cli-book-finder'), path.join(home, '.cache', 'batreader')],
  ];
  for (const [from, to] of moves) {
    try {
      const src = await stat(from).catch(() => null);
      if (!src || !src.isDirectory()) continue;
      const dst = await stat(to).catch(() => null);
      if (dst) {
        // both exist: move only the contents that the new dir is missing
        const existing = new Set(await readdir(to));
        for (const entry of await readdir(from)) {
          if (existing.has(entry)) continue;
          await rename(path.join(from, entry), path.join(to, entry));
        }
      } else {
        await rename(from, to);
      }
    } catch { /* a failed adoption must never block reading */ }
  }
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
