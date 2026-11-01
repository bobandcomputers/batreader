/**
 * Reader word-lookup state helpers — pure, testable. The word cursor moves
 * over the visible page's laid-out lines; movement is direction-aware and
 * never sticks on decoration lines ('***', '(') or blank lines.
 *
 * The cursor is (line, word)-based, which goes stale when the section
 * re-layouts (font size / width change). ordinalOf + cursorAtOrdinal map the
 * cursor through a reflow by its Nth-real-word position.
 */

import type { LineWord } from '../dict/words.js';
import { wordsOfLine } from '../dict/words.js';
import { isLookupable } from '../dict/lemmatize.js';

export interface WordCursor { line: number; word: number }

const clampLine = (lines: string[], l: number): number => Math.max(0, Math.min(l, lines.length - 1));

export function clampCursor(cursor: WordCursor, lines: string[]): WordCursor {
  const line = clampLine(lines, cursor.line);
  const words = wordsOfLine(lines[line] ?? '');
  if (!words.length) return { line, word: 0 };
  return { line, word: Math.max(0, Math.min(cursor.word, words.length - 1)) };
}

/** Nearest real word on one line, closest to `preferred`; null when the line has none. */
function nearestOnLine(lines: string[], line: number, preferred: number): WordCursor | null {
  const words = wordsOfLine(lines[line] ?? '');
  if (!words.length) return null;
  const start = Math.max(0, Math.min(preferred, words.length - 1));
  for (let i = start; i >= 0; i--) if (isLookupable(words[i]!.text)) return { line, word: i };
  for (let i = start + 1; i < words.length; i++) if (isLookupable(words[i]!.text)) return { line, word: i };
  return null;
}

/**
 * Direction-aware cursor movement. Vertical moves land on the closest real
 * word of the target line and continue to further lines in the SAME direction
 * — never reversing, never sticking. Word steps cross lines in their own
 * direction. At the document edge the cursor stays where it is.
 */
export function moveWordCursor(lines: string[], cursor: WordCursor, dLine: number, dWord: number): WordCursor {
  if (lines.length === 0) return { line: 0, word: 0 };

  if (dWord !== 0) {
    const dir: 1 | -1 = dWord > 0 ? 1 : -1;
    let { line, word } = clampCursor(cursor, lines);
    for (let steps = 0; steps < lines.length * 4 + 64; steps++) {
      word += dir;
      let words = wordsOfLine(lines[line] ?? '');
      while (word < 0 || word >= words.length) {
        const nextLine = clampLine(lines, line + dir);
        const atEdge = nextLine === line && ((dir === 1 && line >= lines.length - 1) || (dir === -1 && line <= 0));
        if (atEdge) return { line, word: Math.max(0, Math.min(word, Math.max(0, words.length - 1))) };
        line = nextLine;
        words = wordsOfLine(lines[line] ?? '');
        word = dir === 1 ? 0 : words.length - 1;
      }
      const w = words[word];
      if (w && isLookupable(w.text)) return { line, word };
    }
    return clampCursor(cursor, lines);
  }

  const dir: 1 | -1 = dLine >= 0 ? 1 : -1;
  let line = clampLine(lines, cursor.line + dLine);
  for (let steps = 0; steps < lines.length; steps++) {
    if (line < 0 || line >= lines.length) break;
    const hit = nearestOnLine(lines, line, cursor.word);
    if (hit) return hit;
    line += dir;
  }
  // no real word anywhere in that direction — stay on the nearest one overall
  return nearestOnLine(lines, clampCursor(cursor, lines).line, cursor.word) ?? clampCursor(cursor, lines);
}

/** How many real words precede the cursor in reading order (identifies the selection across reflows). */
export function ordinalOf(lines: string[], cursor: WordCursor): number {
  let n = 0;
  for (let l = 0; l < cursor.line && l < lines.length; l++) {
    for (const w of wordsOfLine(lines[l] ?? '')) if (isLookupable(w.text)) n++;
  }
  const words = wordsOfLine(lines[clampLine(lines, cursor.line)] ?? '');
  for (let i = 0; i < cursor.word && i < words.length; i++) if (isLookupable(words[i]!.text)) n++;
  return n;
}

/** Inverse of ordinalOf: the Nth real word of the document; falls back to the last/first real word. */
export function cursorAtOrdinal(lines: string[], ordinal: number): WordCursor {
  let first: WordCursor | null = null;
  let n = 0;
  let last: WordCursor | null = null;
  for (let l = 0; l < lines.length; l++) {
    const words = wordsOfLine(lines[l] ?? '');
    for (let i = 0; i < words.length; i++) {
      if (!isLookupable(words[i]!.text)) continue;
      if (!first) first = { line: l, word: i };
      if (n === ordinal) return { line: l, word: i };
      n++;
      last = { line: l, word: i };
    }
  }
  return last ?? first ?? { line: 0, word: 0 };
}

export function wordAt(lines: string[], cursor: WordCursor): { line: string; word: LineWord } | null {
  const c = clampCursor(cursor, lines);
  const words = wordsOfLine(lines[c.line] ?? '');
  const word = words[c.word];
  if (!word) return null;
  return { line: lines[c.line]!, word };
}

export function neighborsOf(lines: string[], cursor: WordCursor): { prev?: string; next?: string } {
  const c = clampCursor(cursor, lines);
  const words = wordsOfLine(lines[c.line] ?? '');
  return { prev: words[c.word - 1]?.text, next: words[c.word + 1]?.text };
}

/** First real word at or after `fromLine` — the entry point when word-select mode opens. */
export function firstLookupableFrom(lines: string[], fromLine: number): WordCursor | null {
  for (let l = clampLine(lines, fromLine); l < lines.length; l++) {
    const words = wordsOfLine(lines[l] ?? '');
    for (let i = 0; i < words.length; i++) if (isLookupable(words[i]!.text)) return { line: l, word: i };
  }
  return null;
}

export type PanelState =
  | { kind: 'loading'; word: string }
  | { kind: 'entry'; word: string; lemma: string; result: import('../dict/types.js').LookupResult; senseIdx: number; sentence: string }
  | { kind: 'notfound'; word: string; note?: string };

/**
 * Reading anchor across a reflow (panel open narrows the column; width/font
 * changes otherwise). A reflow renumbers lines; a stale view offset would show
 * text from earlier in the chunk — "jump to the start". Keep the word under the
 * cursor at the SAME on-screen slot it occupied before the reflow.
 */
export function reflowAnchor(oldWordLine: number, oldLineOff: number, page: number, newWordLine: number): number {
  const slot = Math.max(0, Math.min(oldWordLine - oldLineOff, Math.max(0, page - 1)));
  return Math.max(0, newWordLine - slot);
}

export { wordsOfLine };
