/**
 * Global reader preferences (theme, font) — user-level, atomic, never fatal.
 * Kept separate from per-book reading progress on purpose.
 */

import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { stateDir, ensureDir, sweepStaleTmp } from '../paths.js';

export interface ReaderPrefs {
  theme?: string;
  font?: string;
  fontPt?: number;    // font size (only applicable where the terminal accepts font switching)
  wpm?: number;       // RSVP words-per-minute
  scrollLps?: number; // auto-scroll lines per second
  farsi?: boolean;    // Persian translations (abadis) in the lookup panel — set by the in-reader toggle
  mouse?: boolean;    // mouse support in the reader (click = translate, wheel = scroll) — set by the in-reader toggle
  localFolders?: string[]; // extra folders the local-book scan covers, picked by the user (library screen, F key)
}

function file(): string {
  return path.join(stateDir(), 'prefs.json');
}

let saveChain: Promise<void> = Promise.resolve();

export async function loadPrefs(): Promise<ReaderPrefs> {
  try {
    const data = JSON.parse(await readFile(file(), 'utf8')) as ReaderPrefs;
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

export function savePrefs(prefs: ReaderPrefs): void {
  saveChain = saveChain.then(async () => {
    await ensureDir(stateDir());
    await sweepStaleTmp(stateDir());
    let all: ReaderPrefs = {};
    try {
      all = JSON.parse(await readFile(file(), 'utf8'));
    } catch { /* fresh */ }
    const merged = { ...all, ...prefs };
    const tmp = path.join(stateDir(), `.prefs.tmp-${process.pid}-${Date.now()}`);
    await writeFile(tmp, JSON.stringify(merged, null, 2), 'utf8');
    await rename(tmp, file());
  }).catch(() => undefined);
}
