import { open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureDir } from '../paths.js';

export async function readState<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T; }
  catch { return fallback; }
}

// Atomic renames protect readers. The lock also protects read-modify-write
// transactions between the web host and separately running terminal readers.
export async function updateState<T, R>(file: string, fallback: T, update: (value: T) => R | Promise<R>): Promise<R> {
  await ensureDir(path.dirname(file));
  const lock = `${file}.lock`;
  const owner = JSON.stringify({ pid: process.pid, token: randomUUID() });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const handle = await open(lock, 'wx', 0o600);
      try { await handle.writeFile(owner); }
      finally { await handle.close(); }
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      await reapAbandonedLock(lock);
      if (Date.now() >= deadline) throw new Error(`Timed out waiting to save ${path.basename(file)}. Another batreader process may be busy.`);
      await delay(20 + Math.random() * 30);
    }
  }
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    const value = await readState(file, fallback);
    const result = await update(value);
    await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(tmp, file);
    return result;
  } finally {
    await unlink(tmp).catch(() => undefined);
    if (await readFile(lock, 'utf8').catch(() => '') === owner) await unlink(lock).catch(() => undefined);
  }
}

async function reapAbandonedLock(file: string): Promise<void> {
  try {
    const info = await stat(file);
    if (Date.now() - info.mtimeMs < 1_000) return;
    const raw = await readFile(file, 'utf8');
    let pid: number;
    try { pid = JSON.parse(raw).pid; }
    catch {
      if (Date.now() - info.mtimeMs > 30_000 && await readFile(file, 'utf8') === raw) await unlink(file);
      return;
    }
    if (!Number.isInteger(pid) || pid <= 0) return;
    try { process.kill(pid, 0); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH' && await readFile(file, 'utf8') === raw) await unlink(file);
    }
  } catch { /* Another process may have released the lock. */ }
}
