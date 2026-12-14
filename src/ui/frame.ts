/**
 * Hand-drawn panel frames — the reader's grid look (bookokrat-style titled
 * boxes). Ink 8 has no border-title support, and the reader already budgets
 * exact rows per frame, so borders are plain one-row strings: a top edge with
 * an optional left title and right status, a bottom edge, and full side-border
 * rows for self-contained panels. Every helper measures with visualWidth (ANSI
 * is invisible to it) and styles only raw text, so a frame is always exactly
 * `width` columns — a wider frame wraps and grows the frame past the terminal
 * height, which is the one thing the reader can never afford.
 */

import { truncVisual, visualWidth } from '../util/text.js';
import { t } from './theme.js';

const DASH = '─';

/** `╭─ Title ─────────────────── 42% ─╮` — exactly `width` columns. */
export function frameTop(opts: { title?: string; right?: string; width: number }): string {
  const inner = Math.max(3, opts.width - 2); // corners take two columns
  let right = opts.right ?? '';
  if (visualWidth(` ${right} `) > inner - 3) right = truncVisual(right, inner - 4);
  const reserve = right ? visualWidth(` ${right} `) + 1 : 0; // text + the dash before the corner
  let title = opts.title ?? '';
  if (title && visualWidth(`─ ${title} `) > inner - reserve - 1) {
    const cap = inner - reserve - 4; // '─ ' + text + ' ' must still leave ≥1 dash
    title = cap > 2 ? truncVisual(title, cap) : '';
  }
  const leftSeg = title ? `─ ${title} ` : DASH;
  const mid = Math.max(1, inner - visualWidth(leftSeg) - reserve);
  return (
    t.rule('╭─')
    + (title ? t.label(` ${title} `) : '')
    + t.rule(DASH.repeat(mid))
    + (right ? t.secondary(` ${right} `) + t.rule(DASH) : '')
    + t.rule('╮')
  );
}

/** `╰────────────────────────────────────╯` — exactly `width` columns. */
export function frameBottom(width: number): string {
  const inner = Math.max(3, width - 2);
  return t.rule(`╰${DASH.repeat(inner)}╯`);
}

/**
 * One content row between full side borders: `│ text …pad │` — exactly `width`
 * columns. Content is styled as a whole row (panels paint one row one color),
 * so truncation/padding never cuts through an ANSI sequence.
 */
export function frameRow(content: string, width: number, style?: (s: string) => string): string {
  const inner = Math.max(1, width - 2); // side borders take two columns
  const text = truncVisual(content, inner - 1);
  const pad = ' '.repeat(Math.max(0, inner - 1 - visualWidth(text)));
  const body = ` ${text}${pad}`;
  return `${t.rule('│')}${style ? style(body) : body}${t.rule('│')}`;
}
