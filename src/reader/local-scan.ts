/**
 * Local book discovery — find book files already on the user's device so a
 * keyword typed in the library screen shows the matching local books.
 *
 * Scope discipline: scanning NEVER touches the library. Books appear only in
 * the picker; importing one remains an explicit act (⏎ on it). The scan is
 * bounded — depth, file count and a wall-clock deadline — so a huge Downloads
 * folder can never hang the UI or grind the disk.
 */

import { homedir } from 'node:os';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { SUPPORTED } from './import.js';
import { loadPrefs, savePrefs, type ReaderPrefs } from './prefs.js';

export interface LocalBookHit {
  path: string;      // absolute file path
  title: string;     // file name without extension
  ext: string;       // '.epub' etc.
  sizeBytes: number;
  mtimeMs: number;
  folder: string;    // the scanned top-level folder it lives under
}

export interface ScanOptions {
  maxDepth?: number;     // subdirectory levels below each scan folder
  maxFiles?: number;     // total files stat-ed across all folders
  deadlineMs?: number;   // wall-clock budget for the whole scan
  maxHits?: number;      // collected matches before the walk stops early
}

/**
 * The default scan folders: Downloads, Documents, Desktop — wherever the OS
 * puts them for this platform. Injectables keep it testable; win32 also honors
 * USERPROFILE because `os.homedir()` and it can disagree (roaming profiles).
 */
export function defaultFolders(home: string = homedir(), platform: string = process.platform): string[] {
  const base = platform === 'win32' ? (process.env.USERPROFILE || home) : home;
  return ['Downloads', 'Documents', 'Desktop'].map((name) => path.join(base, name));
}

/** '~/Downloads' and '~' itself resolve to the real home directory. */
export function expandHome(raw: string, home: string = homedir()): string {
  if (raw === '~') return home;
  if (raw.startsWith('~/' + '') || raw.startsWith('~\\')) return path.join(home, raw.slice(2));
  return raw;
}

/**
 * User-picked scan folders, persisted in prefs (`localFolders`). Defaults are
 * always scanned; these are strictly ADDITIONS — the user asked for extra
 * places, so the defaults can never be accidentally disabled by a bad save.
 */
export async function loadScanFolders(): Promise<string[]> {
  const prefs = await loadPrefs();
  return Array.isArray(prefs.localFolders) ? prefs.localFolders : [];
}

export async function saveScanFolders(folders: string[]): Promise<void> {
  await savePrefs({ localFolders: folders } as ReaderPrefs);
}

/**
 * Enter on a folder path TOGGLES it: save if new, remove if already picked.
 * Removal can only touch picked folders — the defaults stay untouchable.
 */
export async function toggleScanFolder(raw: string): Promise<{ added: boolean; folder: string; folders: string[] }> {
  const folder = path.resolve(expandHome(raw.trim()));
  if (!folder || folder === '/' || folder === path.parse(folder).root) {
    return { added: false, folder, folders: await loadScanFolders() };
  }
  const folders = await loadScanFolders();
  const existing = folders.findIndex((f) => f.toLowerCase() === folder.toLowerCase());
  if (existing >= 0) {
    folders.splice(existing, 1);
    await saveScanFolders(folders);
    return { added: false, folder, folders };
  }
  folders.push(folder);
  await saveScanFolders(folders);
  return { added: true, folder, folders };
}

/** Directories that are pure noise for a book scan — never descended into. */
const SKIP_DIRS = new Set(['node_modules', 'appdata', '$recycle.bin', 'system volume information', 'library', '.trash']);

function isSkippable(name: string): boolean {
  if (name.startsWith('.')) return true; // hidden dirs and macOS resource forks
  return SKIP_DIRS.has(name.toLowerCase());
}

/** Filename match: case-insensitive, every whitespace-separated token must appear. */
export function filenameMatches(title: string, keyword: string): boolean {
  const tokens = keyword.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  const hay = title.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

/**
 * Scan the given folders (defaults + picked, deduplicated, existing only) for
 * book files whose filename matches the keyword. Returns matches ranked:
 * token-prefix titles first, then most recently modified.
 */
export async function scanLocalBooks(keyword: string, folders?: string[], opts: ScanOptions = {}): Promise<LocalBookHit[]> {
  const clean = keyword.trim();
  if (!clean) return [];
  const hits = await walkBookFiles({
    ...opts,
    folders,
    accept: (_title, _ext) => filenameMatches(_title, clean),
  });
  const first = clean.toLowerCase().split(/\s+/)[0]!;
  hits.sort((a, b) => {
    const ka = a.title.toLowerCase().startsWith(first) ? 0 : 1;
    const kb = b.title.toLowerCase().startsWith(first) ? 0 : 1;
    if (ka !== kb) return ka - kb;
    return b.mtimeMs - a.mtimeMs;
  });
  return hits;
}

/**
 * The BROWSE scan: every book file in the scan folders, no keyword needed —
 * the user may not remember a name; they pick from the list. Newest first
 * (fresh downloads surface at the top, matching "new books easily findable").
 */
export async function scanAllLocalBooks(folders?: string[], opts: ScanOptions = {}): Promise<LocalBookHit[]> {
  const hits = await walkBookFiles({ ...opts, folders, maxHits: opts.maxHits ?? 500, accept: () => true });
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hits;
}

interface WalkOpts extends ScanOptions {
  folders?: string[];
  accept: (title: string, ext: string) => boolean;
}

/** Shared bounded walk: depth/file/time/hit caps, junk skipping, root merging. */
async function walkBookFiles(opts: WalkOpts): Promise<LocalBookHit[]> {
  const maxDepth = opts.maxDepth ?? 4;
  const maxFiles = opts.maxFiles ?? 4000;
  const maxHits = opts.maxHits ?? 200;
  const deadline = Date.now() + (opts.deadlineMs ?? 2500);

  const roots: string[] = [];
  // explicitly passed folders REPLACE the defaults (direct API use); the
  // picker without folders scans defaults + user picks. Picks come FIRST —
  // the user just asked for them, and a slow default folder must never eat
  // the deadline before the picked folder is reached.
  const raws = opts.folders && opts.folders.length
    ? opts.folders
    : [...await loadScanFolders(), ...defaultFolders()];
  for (const raw of raws) {
    const dir = path.resolve(expandHome(raw));
    if (roots.some((r) => r.toLowerCase() === dir.toLowerCase())) continue;
    try {
      if ((await stat(dir)).isDirectory()) roots.push(dir);
    } catch { /* folder doesn't exist — skip quietly */ }
  }

  const hits: LocalBookHit[] = [];
  let filesSeen = 0;

  const walk = async (dir: string, depth: number, root: string): Promise<void> => {
    if (depth > maxDepth || filesSeen >= maxFiles || Date.now() > deadline || hits.length >= maxHits) return;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch { /* unreadable (permissions) — skip */ return; }
    for (const name of names) {
      if (filesSeen >= maxFiles || Date.now() > deadline) return;
      const full = path.join(dir, name);
      let st;
      try {
        st = await stat(full);
      } catch { /* raced delete — skip */ continue; }
      filesSeen++;
      if (st.isDirectory()) {
        if (isSkippable(name)) continue;
        await walk(full, depth + 1, root);
        continue;
      }
      if (!st.isFile()) continue;
      const ext = path.extname(name).toLowerCase();
      if (!SUPPORTED.has(ext)) continue;
      const title = path.basename(name, ext);
      if (!opts.accept(title, ext)) continue;
      hits.push({ path: full, title, ext, sizeBytes: st.size, mtimeMs: st.mtimeMs, folder: root });
    }
  };

  // sequential walk: parallel roots interleave stat storms and thrash the disk
  for (const root of roots) await walk(root, 0, root);
  return hits;
}
