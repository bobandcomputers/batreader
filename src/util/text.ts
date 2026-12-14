/**
 * Width-aware text helpers for terminal layout — a grapheme is not a column
 * (emoji are two columns, combining marks zero), so `.length`/grapheme counts
 * silently misalign anything measured against them.
 */

import stringWidth from 'string-width';
import sliceAnsi from 'slice-ansi';

/** Displayed column count of a string (ANSI codes excluded by string-width). */
export function visualWidth(s: string): number {
  return stringWidth(s);
}

/** Clip to at most n columns, appending an ellipsis only when actually cut. */
export function truncVisual(s: string, n: number): string {
  if (n <= 0) return '';
  if (visualWidth(s) <= n) return s;
  const cut = n - 1;
  let out = '';
  for (const grapheme of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(s)) {
    if (visualWidth(out + grapheme.segment) > cut) break;
    out += grapheme.segment;
  }
  return out + '…';
}

/** Keep the end of a file path or typed query visible as the field fills. */
export function tail(text: string, width: number): string {
  const size = visualWidth(text);
  if (width < 2) return truncVisual(text, width);
  return size <= width ? text : '…' + sliceAnsi(text, size - width + 1, size);
}

/**
 * OSC 8 clickable hyperlink. Unsupported terminals (and pipes) simply ignore
 * the escape and show `text` — the sequence is additive and always safe to
 * emit for TTY output. See gist.github.com/egmontkob/eb114294efbcd5adb1944c9f3cb5feda.
 */
export function hyperlink(text: string, url: string): string {
  if (!process.stdout.isTTY) return text;
  return `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
}
