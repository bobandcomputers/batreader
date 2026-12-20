import path from 'node:path';
import { stateDir } from '../paths.js';
import { readState, updateState } from './state-file.js';

export interface TextAnchor { block: number; offset: number }
export interface ProgressLocation { sectionId?: string; sectionIdx: number; lineOff: number; textWidth?: number; anchor?: TextAnchor }
export interface Bookmark extends ProgressLocation { sectionId: string; label?: string; createdAt: number }
export interface SectionProgress { maxLine: number; lines: number }
export interface ProgressRecord {
  bookId: string;
  format: string;
  fingerprint: string;
  location: ProgressLocation;
  percent?: number;
  minutesLeft?: number;
  bookmarks?: Bookmark[];
  prefs?: { columnWidth?: number; columnFrac?: number };
  sections?: Record<string, SectionProgress>;
  updatedAt: number;
  revision?: number;
  writer?: string;
}

export class ProgressConflict extends Error {
  constructor(public current: ProgressRecord | undefined) {
    super('This book has newer progress from another reading session.');
  }
}

export function readingPercent(sections: number, index: number, line: number, lines: number): number {
  if (!sections) return 0;
  const fraction = lines > 0 ? Math.min(1, line / lines) : 0;
  return Math.max(0, Math.min(100, Math.round(100 * (index + fraction) / sections)));
}

function file(): string { return path.join(stateDir(), 'progress.json'); }
let saveChain: Promise<unknown> = Promise.resolve();

export async function loadProgress(bookId?: string): Promise<ProgressRecord | undefined> {
  const all = await loadAllProgress();
  return bookId ? all[bookId] : undefined;
}

// Callers that edit a record use its revision as a compare-and-swap token.
// A stale phone tab or idle terminal can never silently rewind another session.
export function saveProgress(rec: ProgressRecord, expectedRevision?: number): Promise<ProgressRecord> {
  const target = file();
  const run = saveChain.then(() => updateState<Record<string, ProgressRecord>, ProgressRecord>(target, {}, all => {
    const current = all[rec.bookId];
    if (expectedRevision !== undefined && (current?.revision ?? 0) !== expectedRevision) throw new ProgressConflict(current);
    const saved = { ...current, ...rec, revision: (current?.revision ?? 0) + 1, updatedAt: Date.now() };
    all[rec.bookId] = saved;
    return saved;
  }));
  saveChain = run.catch(() => undefined);
  return run;
}

export async function loadAllProgress(): Promise<Record<string, ProgressRecord>> {
  await saveChain;
  const all = await readState<Record<string, ProgressRecord>>(file(), {});
  return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
}

export function deleteProgress(bookId: string): Promise<void> {
  const target = file();
  const run = saveChain.then(() => updateState<Record<string, ProgressRecord>, void>(target, {}, all => { delete all[bookId]; }));
  saveChain = run.catch(() => undefined);
  return run;
}
