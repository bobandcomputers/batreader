/**
 * Global reader preferences (theme, font) — user-level, atomic, never fatal.
 * Kept separate from per-book reading progress on purpose.
 */

import path from 'node:path';
import { stateDir } from '../paths.js';
import { readState, updateState } from './state-file.js';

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
  await saveChain;
  const data = await readState<ReaderPrefs>(file(), {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

export function savePrefs(prefs: ReaderPrefs): Promise<void> {
  const target = file();
  const run = saveChain.then(() => updateState<ReaderPrefs, void>(target, {}, all => { Object.assign(all, prefs); }));
  saveChain = run.catch(() => undefined);
  return run;
}
