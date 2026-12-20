/**
 * System font discovery + ranking for reading, and best-effort terminal font switching.
 * Honest limits: only some terminals accept font-switch escape codes (kitty, WezTerm via
 * OSC 50); elsewhere the choice is saved and the user sets it in the emulator itself.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type FontTier = 'reading' | 'mono' | 'other';
export interface RankedFont { name: string; tier: FontTier }
export interface SystemFontFace { family: string; file: string; style: 'normal' | 'italic'; weight: number }

/** Proven reading-grade monospace faces, best-first. Case-insensitive match. */
export const READING_FONTS = [
  'jetbrains mono', 'iosevka', 'fira code', 'fira mono', 'cascadia code', 'cascadia mono',
  'source code pro', 'ibm plex mono', 'hack', 'victor mono', 'menlo', 'monaco', 'consolas',
  'inconsolata', 'dejavu sans mono', 'liberation mono', 'noto sans mono', 'ubuntu mono',
  'roboto mono', 'sf mono', 'anonymous pro', 'courier prime', 'overpass mono', 'go mono',
];

/** Parse `fc-list : family`-style output: one line per font, families comma-separated. */
export function parseFcList(raw: string): string[] {
  const seen = new Map<string, string>();
  for (const line of raw.split('\n')) {
    for (const part of line.split(',')) {
      const name = part.trim();
      const key = name.toLowerCase();
      if (name && !seen.has(key)) seen.set(key, name);
    }
  }
  return [...seen.values()];
}

/** Best-for-reading first: curated list order, then other monospace, then everything else. */
export function rankFonts(all: string[], mono: string[]): RankedFont[] {
  const monoSet = new Set(mono.map((m) => m.toLowerCase()));
  const reading: RankedFont[] = [];
  for (const cur of READING_FONTS) {
    const hit = all.find((f) => f.toLowerCase() === cur || f.toLowerCase().startsWith(cur + ' '));
    if (hit) reading.push({ name: hit, tier: 'reading' });
  }
  const rest = all
    .filter((f) => !reading.some((r) => r.name === f))
    .sort((a, b) => a.localeCompare(b));
  const others: RankedFont[] = rest.map((f) => ({ name: f, tier: monoSet.has(f.toLowerCase()) ? 'mono' : 'other' }));
  return [...reading, ...others];
}

export async function listSystemFonts(): Promise<RankedFont[] | null> {
  try {
    const [allOut, monoOut] = await Promise.all([
      run('fc-list', [':', 'family'], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 }),
      run('fc-list', [':mono', 'family'], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 }),
    ]);
    return rankFonts(parseFcList(allOut.stdout), parseFcList(monoOut.stdout));
  } catch {
    return null; // fontconfig absent or failing — picker says so, no guessing
  }
}

/** Browser-readable system font faces for the paired web reader. */
export async function listSystemFontFaces(): Promise<SystemFontFace[] | null> {
  try {
    const { stdout } = await run('fc-list', ['--format', '%{family}\t%{file}\t%{style}\t%{weight}\n'], {
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    const faces = new Map<string, SystemFontFace>();
    for (const line of stdout.split('\n')) {
      const [rawFamilies, file, rawStyle, rawWeight] = line.split('\t');
      if (!rawFamilies || !file || !rawStyle) continue;
      if (!/\.(?:ttf|otf|ttc|woff2?)$/i.test(file)) continue;
      const style = /italic|oblique/i.test(rawStyle) ? 'italic' : 'normal';
      const weight = cssFontWeight(rawStyle, Number(rawWeight));
      for (const rawFamily of rawFamilies.split(',')) {
        const family = rawFamily.trim();
        if (!family) continue;
        const key = `${family.toLocaleLowerCase()}\0${file}\0${style}\0${weight}`;
        if (!faces.has(key)) faces.set(key, { family, file, style, weight });
      }
    }
    return [...faces.values()];
  } catch {
    return null;
  }
}

function cssFontWeight(style: string, fontconfigWeight: number): number {
  const name = style.toLocaleLowerCase();
  if (/extra.?black|ultra.?black|heavy|black/.test(name)) return 900;
  if (/extra.?bold|ultra.?bold/.test(name)) return 800;
  if (/semi.?bold|demi.?bold/.test(name)) return 600;
  if (/\bbold\b/.test(name)) return 700;
  if (/medium/.test(name)) return 500;
  if (/extra.?light|ultra.?light/.test(name)) return 200;
  if (/\blight\b/.test(name)) return 300;
  if (Number.isFinite(fontconfigWeight) && fontconfigWeight >= 180) return 700;
  return 400;
}

/** Terminals known to honor OSC 50 font switching. */
export function fontSwitchSupported(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.KITTY_WINDOW_ID) || /kitty/.test(env.TERM ?? '') || Boolean(env.WEZTERM_EXECUTABLE);
}

/** Send the font-switch sequence (optionally with a size: "family 14"). Injectable writer/env keeps this testable. */
export async function applyTerminalFont(
  family: string,
  opts: { size?: number; write?: (s: string) => void; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  if (!fontSwitchSupported(opts.env ?? process.env)) return false;
  const write = opts.write ?? ((s: string) => process.stdout.write(s));
  const clean = family.replace(/[\x07\x1b\\]/g, '');
  const payload = opts.size && opts.size > 0 ? `${clean} ${Math.round(opts.size)}` : clean;
  write(`\x1b]50;${payload}\x07`);
  return true;
}
