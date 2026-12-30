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
import { cleanWordToken, isLookupable } from '../dict/lemmatize.js';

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
        if (atEdge) return clampCursor(cursor, lines);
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

/**
 * Width-stable identity of a word for reflow anchoring. Laid-out TOKENS are
 * not stable across re-wraps: the wrapper can break 'e-mail' at the hyphen
 * into 'e-' + 'mail' in a narrower column, so a whole-section ordinal drifts
 * by every split fragment before the word — textbook PDFs split constantly
 * and every reflow (panel open/close, resize) re-anchored to a DIFFERENT
 * word than the one clicked. The paragraph's text is identical at every
 * width, so counting prior occurrences of the token's clean text WITHIN its
 * paragraph survives any re-wrap.
 */
export interface RefAnchor { para: number; text: string; occ: number; ordinal: number; line: number }

/** Paragraph boundaries: the layout emits one blank line after every
 *  paragraph at every width, so the blank count before a line is stable. */
function paraIndexOf(lines: string[], line: number): number {
  let n = 0;
  for (let l = 0; l < line && l < lines.length; l++) if (lines[l]!.trim() === '') n++;
  return n;
}

/** [start, blankSeparator) span of the para-th paragraph; null when the layout has fewer. */
function paraSpan(lines: string[], para: number): [number, number] | null {
  let idx = 0, start = 0;
  for (let l = 0; l < lines.length; l++) {
    if (lines[l]!.trim() === '') {
      if (idx === para) return [start, l];
      idx++; start = l + 1;
    }
  }
  return idx === para ? [start, lines.length] : null;
}

/** Identity of the word under `cursor`, valid across re-wraps; null for
 *  tokens without a clean word form (numbers, URLs) — those callers keep the
 *  whole-section ordinal. */
export function anchorAt(lines: string[], cursor: WordCursor): RefAnchor | null {
  if (!lines.length) return null;
  const c = clampCursor(cursor, lines);
  const word = wordsOfLine(lines[c.line] ?? '')[c.word];
  if (!word) return null;
  const text = cleanWordToken(word.text);
  if (!text) return null;
  const para = paraIndexOf(lines, c.line);
  const span = paraSpan(lines, para);
  let occ = 0;
  if (span) {
    const [s, e] = span;
    for (let l = s; l < e && l <= c.line; l++) {
      const ws = wordsOfLine(lines[l] ?? '');
      const upto = l === c.line ? c.word : ws.length;
      for (let i = 0; i < upto; i++) if (cleanWordToken(ws[i]!.text) === text) occ++;
    }
  }
  return { para, text, occ, ordinal: ordinalOf(lines, c), line: c.line };
}

/** Find a RefAnchor in a re-wrapped layout. Null when the token no longer
 *  appears whole in its paragraph (it was itself split) — the caller falls
 *  back to the whole-section ordinal. */
export function resolveAnchor(lines: string[], a: RefAnchor): WordCursor | null {
  const span = paraSpan(lines, a.para);
  if (!span) return null;
  const [s, e] = span;
  let occ = 0;
  for (let l = s; l < e; l++) {
    const ws = wordsOfLine(lines[l] ?? '');
    for (let i = 0; i < ws.length; i++) {
      if (cleanWordToken(ws[i]!.text) === a.text) {
        if (occ === a.occ) return { line: l, word: i };
        occ++;
      }
    }
  }
  return null;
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
  // Adjacent words can wrap onto another row. A blank paragraph break stops the lookup.
  return {
    prev: words[c.word - 1]?.text ?? wordsOfLine(lines[c.line - 1] ?? '').at(-1)?.text,
    next: words[c.word + 1]?.text ?? wordsOfLine(lines[c.line + 1] ?? '')[0]?.text,
  };
}

/** First real word at or after `fromLine` — the entry point when word-select mode opens. */
export function firstLookupableFrom(lines: string[], fromLine: number): WordCursor | null {
  for (let l = clampLine(lines, fromLine); l < lines.length; l++) {
    const words = wordsOfLine(lines[l] ?? '');
    for (let i = 0; i < words.length; i++) if (isLookupable(words[i]!.text)) return { line: l, word: i };
  }
  return null;
}

/**
 * Typeahead jump: the first lookupable word on the VISIBLE page whose cleaned
 * text starts with `prefix` (case-insensitive), in reading order, plus the
 * total match count on that page. Scope is exactly the on-screen window —
 * this is "go to the word I'm looking at", not a document search. A prefix
 * shorter than one character moves nothing.
 */
export function findWordOnPage(
  lines: string[],
  lineOff: number,
  page: number,
  prefix: string,
): { match: WordCursor; count: number } | null {
  const needle = prefix.trim().toLowerCase();
  if (needle.length < 1) return null;
  const start = clampLine(lines, lineOff);
  const end = Math.min(lines.length, start + Math.max(1, page));
  let match: WordCursor | null = null;
  let count = 0;
  for (let l = start; l < end; l++) {
    const words = wordsOfLine(lines[l] ?? '');
    for (let i = 0; i < words.length; i++) {
      const cleaned = cleanWordToken(words[i]!.text).toLowerCase();
      if (!isLookupable(words[i]!.text) || !cleaned.startsWith(needle)) continue;
      count++;
      if (!match) match = { line: l, word: i };
    }
  }
  return match ? { match, count } : null;
}

export type PanelState =
  | { kind: 'loading'; word: string }
  | { kind: 'entry'; word: string; lemma: string; result: import('../dict/types.js').LookupResult; senseIdx: number; sentence: string; farsi?: import('../dict/types.js').FarsiTranslation }
  | { kind: 'notfound'; word: string; sentence: string; note?: string; farsi?: import('../dict/types.js').FarsiTranslation };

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

/** Resolve only on a width change. Ordinary scrolling never has to count the
 * words between the beginning of a long chapter and the current page. */
export function reflowWord(before: string[], after: string[], cursor: WordCursor): WordCursor {
  const anchor = anchorAt(before, cursor);
  return (anchor && resolveAnchor(after, anchor)) ?? cursorAtOrdinal(after, anchor?.ordinal ?? ordinalOf(before, cursor));
}

export function reflowLine(before: string[], after: string[], line: number): number {
  if (line <= 0 || !before.length || !after.length) return 0;
  const cursor = firstLookupableFrom(before, line);
  if (!cursor || cursor.line > line + 1) return Math.floor(line * after.length / before.length);
  return Math.max(0, reflowWord(before, after, cursor).line - (cursor.line - line));
}

/**
 * Panel scroll target when the AI-explain block arrives. The block sits after
 * however many lines the entry needed — its position in the panel's content
 * chunk is arbitrary — so a block that lands below the fold is scrolled into
 * view instead of leaving the window parked at the entry's top. "Visible"
 * means a real chunk of the block is on screen: a lone first line at the
 * window's bottom edge is exactly the burial this rule exists to prevent.
 */
export function revealExplainScroll(scroll: number, body: number, total: number, explainStart: number): number {
  const max = Math.max(0, total - body);
  if (explainStart < 0) return Math.min(scroll, max);
  if (explainStart >= scroll && explainStart + 4 < scroll + body) return Math.min(scroll, max);
  return Math.min(Math.max(0, explainStart), max);
}

export { wordsOfLine };
