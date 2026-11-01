/**
 * Reading progress persistence — atomic JSON in XDG state dir.
 * Corrupt file quarantined, never fatal; changed fingerprint → nearest reliable resume.
 */

import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { stateDir, ensureDir, sweepStaleTmp } from '../paths.js';

export interface ProgressLocation { sectionId?: string; sectionIdx: number; lineOff: number }
export interface Bookmark { sectionId: string; sectionIdx: number; lineOff: number; label?: string; createdAt: number }
export interface ProgressRecord {
  bookId: string;
  format: string;
  fingerprint: string;
  location: ProgressLocation;
  bookmarks?: Bookmark[];
  prefs?: { columnWidth?: number; columnFrac?: number };
  updatedAt: number;
}

function file(): string { return path.join(stateDir(), 'progress.json'); }

let saveChain: Promise<void> = Promise.resolve();

export async function loadProgress(bookId?: string): Promise<ProgressRecord | undefined> {
  try {
    const data = JSON.parse(await readFile(file(), 'utf8')) as Record<string, ProgressRecord>;
    return bookId ? data[bookId] : undefined;
  } catch (e) {
    // corrupt → quarantine and start fresh
    try {
      const s = await stat(file());
      if (s.isFile()) {
        const bak = `${file()}.bak-${Date.now()}`;
        await rename(file(), bak);
      }
    } catch { /* nothing to quarantine */ }
    return undefined;
  }
}

export function saveProgress(rec: ProgressRecord): void {
  saveChain = saveChain.then(async () => {
    await ensureDir(stateDir());
    await sweepStaleTmp(stateDir());
    let all: Record<string, ProgressRecord> = {};
    try {
      all = JSON.parse(await readFile(file(), 'utf8'));
    } catch { /* fresh */ }
    all[rec.bookId] = rec;
    const tmp = path.join(stateDir(), `.progress.tmp-${process.pid}-${Date.now()}`);
    await writeFile(tmp, JSON.stringify(all), 'utf8');
    await rename(tmp, file());
  }).catch(() => undefined);
}

export async function loadAllProgress(): Promise<Record<string, ProgressRecord>> {
  try {
    return JSON.parse(await readFile(file(), 'utf8'));
  } catch {
    return {};
  }
}

export function deleteProgress(bookId: string): Promise<void> {
  const run = saveChain.then(async () => {
    let all: Record<string, ProgressRecord> = {};
    try {
      all = JSON.parse(await readFile(file(), 'utf8'));
    } catch { return; }
    if (!(bookId in all)) return;
    delete all[bookId];
    const tmp = path.join(stateDir(), `.progress.tmp-${process.pid}-${Date.now()}`);
    await writeFile(tmp, JSON.stringify(all), 'utf8');
    await rename(tmp, file());
  }).catch(() => undefined);
  saveChain = run;
  return run;
}

void mkdir;
