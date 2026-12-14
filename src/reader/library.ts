/**
 * Local library — books opened once are cached and listed app-first, so
 * re-reading never re-downloads. Entry removal also clears the cached copy
 * and reading progress: deleting a book leaves nothing behind.
 */

import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { stateDir, cacheDir, ensureDir, sweepStaleTmp } from '../paths.js';
import { deleteProgress, loadProgress } from './persistence.js';

export interface LibraryEntry {
  bookId: string;
  url: string;           // where the bytes live: the file path (or the saved source of an imported book)
  sourceUrl?: string;    // original path before an import moved it into the library
  title?: string;
  author?: string;
  format: string;
  sizeBytes: number;
  sections: number;
  addedAt: number;
  lastOpenedAt: number;
  lastSectionIdx?: number;
}

function file(): string {
  return path.join(stateDir(), 'library.json');
}

export async function loadLibrary(): Promise<Record<string, LibraryEntry>> {
  try {
    const data = JSON.parse(await readFile(file(), 'utf8')) as Record<string, LibraryEntry>;
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/** Import can refresh the saved copy before the reader has parsed its metadata. */
export function upsertLibrary(input: Pick<LibraryEntry, 'bookId' | 'url' | 'sourceUrl' | 'format' | 'sizeBytes' | 'title' | 'author'> & { sections?: number }): Promise<void> {
  const run = saveChain.then(async () => {
    await ensureDir(stateDir());
    await sweepStaleTmp(stateDir());
    let all: Record<string, LibraryEntry> = {};
    try {
      all = JSON.parse(await readFile(file(), 'utf8'));
    } catch { /* fresh */ }
    const prev = all[input.bookId];
    all[input.bookId] = {
      ...input,
      title: input.title ?? prev?.title ?? path.parse(input.url).name,
      author: input.author ?? prev?.author,
      sections: input.sections ?? prev?.sections ?? 0,
      addedAt: prev?.addedAt ?? Date.now(),
      lastOpenedAt: Date.now(),
      lastSectionIdx: prev?.lastSectionIdx,
    };
    const tmp = path.join(stateDir(), `.library.tmp-${process.pid}-${Date.now()}`);
    await writeFile(tmp, JSON.stringify(all, null, 2), 'utf8');
    await rename(tmp, file());
  });
  saveChain = run.then(() => undefined, () => undefined);
  return run;
}

/** Sync the entry's last-known position from the progress store (post-reading). */
export function syncLibraryProgress(bookId: string): void {
  saveChain = saveChain.then(async () => {
    const rec = await loadProgress(bookId);
    if (!rec) return;
    const all = await loadLibrary();
    const entry = all[bookId];
    if (!entry) return;
    entry.lastSectionIdx = rec.location.sectionIdx;
    entry.lastOpenedAt = Math.max(entry.lastOpenedAt, rec.updatedAt);
    const tmp = path.join(stateDir(), `.library.tmp-${process.pid}-${Date.now()}`);
    await writeFile(tmp, JSON.stringify(all, null, 2), 'utf8');
    await rename(tmp, file());
  }).catch(() => undefined);
}

/** Remove the entry, its cached content, and its reading progress. */
export async function removeLibrary(bookId: string): Promise<void> {
  await flushLibraryWrites();
  const all = await loadLibrary();
  delete all[bookId];
  await ensureDir(stateDir());
  const tmp = path.join(stateDir(), `.library.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmp, JSON.stringify(all, null, 2), 'utf8');
  await rename(tmp, file());
  await deleteProgress(bookId);
  await rm(path.join(cacheDir(), 'content', bookId), { recursive: true, force: true }).catch(() => undefined);
}

let saveChain: Promise<void> = Promise.resolve();

export function flushLibraryWrites(): Promise<void> {
  return saveChain;
}
