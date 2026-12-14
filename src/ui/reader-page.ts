import { truncVisual as fit, visualWidth } from '../util/text.js';
import { padRow } from './overlay.js';
import { center, hints, oneLine, progressTrack } from './shelf.js';
import { t } from './theme.js';

/** The mouse and the painter use the same coordinates, including the page margins. */
export function pageLayout(cols: number, rows: number, fraction: number, sidebar: boolean, lookup: boolean, focus: boolean) {
  const margin = cols >= 68 ? 2 : cols >= 28 ? 1 : 0;
  const rail = cols - margin * 2;
  const popupLookup = lookup && rail < 61;
  const panelW = !lookup ? 0 : popupLookup ? Math.min(48, rail - 4) : Math.min(46, Math.max(26, Math.round(cols * 0.32)));
  const panelSpace = popupLookup || !lookup ? 0 : panelW + 1;
  const canShowSidebar = rail - panelSpace >= 68;
  const sbW = sidebar && canShowSidebar ? Math.min(38, Math.round(cols * 0.30)) : 0;
  const sideSpace = sbW ? sbW + 1 : 0;
  const available = rail - sideSpace - panelSpace;
  const target = Math.round(cols * Math.min(0.95, Math.max(0.35, fraction))) - 1;
  const textW = Math.max(2, Math.min(available - 4, Math.max(39, target)));
  const frameW = Math.min(available, textW + 4 + 2 * Math.floor(textW / 6));
  const gutter = Math.floor((frameW - textW) / 2);
  const inset = Math.floor((available - frameW) / 2);
  const frameLeft = margin + sideSpace + inset;
  const header = focus || rows < 16 ? 0 : rows >= 28 ? 2 : 1;
  const footer = focus ? 0 : rows >= 28 ? 3 : rows >= 7 ? 2 : 1;
  const frameH = Math.max(3, rows - header - footer);
  const padding = frameH >= 17 ? 1 : 0;
  const page = frameH - 2 - 2 * padding;
  const contentTop = header + 1 + padding;
  const railWidth = Math.min(rail, Math.max(94, frameW + sideSpace + panelSpace));
  return { margin, railWidth, canShowSidebar, sbW, panelW, popupLookup, frameW, frameH, frameLeft,
    textW, gutter, header, footer, padding, page, contentTop };
}

export type Command = [string, string];

export function runningHead(width: number, format: string, author: string, actions: Command[]): string {
  const brand = width >= 38 ? t.label('BATREADER') + '   ' : '';
  const name = brand + t.text(format.toUpperCase());
  const keys = hints(width - visualWidth(name) - 2, actions);
  const available = width - visualWidth(keys);
  const by = available - visualWidth(name) - 7;
  const left = name + (author && by > 6 ? t.secondary('  ·  ' + fit(oneLine(author), by)) : '');
  return padRow(left, available) + keys;
}

function bookProgress(width: number, pct: number): string {
  const barW = width >= 76 ? 16 : width >= 50 ? 10 : width >= 32 ? 6 : 0;
  return (width >= 50 ? t.secondary('Book  ') : '')
    + (barW ? progressTrack(pct, barW) + ' ' : '') + t.accent(`${pct}%`);
}

export function readingPlace(width: number, left: string, pct: number): string {
  const right = bookProgress(width, pct);
  return padRow(left, width - visualWidth(right)) + right;
}

export function placeBudget(width: number, pct: number): number {
  return Math.max(0, width - visualWidth(bookProgress(width, pct)) - 2);
}

export function commandRow(width: number, primary: Command, commands: Command[], end: Command = ['?', 'Help']): string {
  const right = hints(width, [end]);
  const room = width - visualWidth(right);
  const action = ` ${primary[0]} ${primary[1]} `;
  if (room <= action.length) return padRow(hints(room - 1, [primary]), room) + right;
  const gap = width < 52 ? '  ' : '   ';
  const rest = hints(room - action.length - 2 * gap.length, commands);
  return padRow(t.now(action) + (rest ? gap + rest : ''), room) + right;
}

export function headingIndent(line: string, textW: number): number {
  return line.startsWith('## ') ? Math.max(0, Math.floor((textW - visualWidth(line.slice(3))) / 2)) : 0;
}

export function pageRow(content: string, width: number, inset: number): string {
  return t.rule('│') + padRow(' '.repeat(inset - 1) + content, width - 2) + t.rule('│');
}

export function speedRows(word: string, pivot: number, context: string, width: number, page: number): string[] {
  const rows = Array<string>(page).fill('');
  const mid = Math.floor((page - 1) / 2);
  const letters = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word), part => part.segment);
  const at = Math.min(letters.length - 1, pivot);
  const before = letters.slice(0, at).join('');
  const start = Math.max(0, Math.min(Math.floor(width / 2) - visualWidth(before), width - visualWidth(word)));
  const after = fit(letters.slice(at + 1).join(''), width - start - visualWidth(before + letters[at]));
  rows[mid] = ' '.repeat(start) + t.heading(before) + t.now(letters[at]) + t.heading(after);
  if (context && mid + 2 < page) rows[mid + 2] = center(t.secondary(fit(context, width)), width);
  return rows;
}
