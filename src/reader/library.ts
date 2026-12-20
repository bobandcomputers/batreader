/**
 * Local library — books opened once are cached and listed app-first, so
 * re-reading never re-downloads. Entry removal also clears the cached copy
 * and reading progress: deleting a book leaves nothing behind.
 */

import { rm } from 'node:fs/promises';
import path from 'node:path';
import { stateDir, cacheDir } from '../paths.js';
import { deleteProgress, loadProgress } from './persistence.js';
import { readState, updateState } from './state-file.js';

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
  const data = await readState<Record<string, LibraryEntry>>(file(), {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

/** Import can refresh the saved copy before the reader has parsed its metadata. */
export function upsertLibrary(input: Pick<LibraryEntry, 'bookId' | 'url' | 'sourceUrl' | 'format' | 'sizeBytes' | 'title' | 'author'> & { sections?: number }): Promise<void> {
  const target = file();
  const run = saveChain.then(() => updateState<Record<string, LibraryEntry>, void>(target, {}, all => {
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
  }));
  saveChain = run.then(() => undefined, () => undefined);
  return run;
}

/** Sync the entry's last-known position from the progress store (post-reading). */
export function syncLibraryProgress(bookId: string): void {
  const target = file();
  saveChain = saveChain.then(async () => {
    const rec = await loadProgress(bookId);
    if (!rec) return;
    await updateState<Record<string, LibraryEntry>, void>(target, {}, all => {
      const entry = all[bookId];
      if (!entry) return;
      entry.lastSectionIdx = rec.location.sectionIdx;
      entry.lastOpenedAt = Math.max(entry.lastOpenedAt, rec.updatedAt);
    });
  }).catch(() => undefined);
}

/** Remove the entry, its cached content, and its reading progress. */
export async function removeLibrary(bookId: string): Promise<void> {
  await flushLibraryWrites();
  await updateState<Record<string, LibraryEntry>, void>(file(), {}, all => { delete all[bookId]; });
  await deleteProgress(bookId);
  await rm(path.join(cacheDir(), 'content', bookId), { recursive: true, force: true }).catch(() => undefined);
}

let saveChain: Promise<void> = Promise.resolve();

export function flushLibraryWrites(): Promise<void> {
  return saveChain;
}
