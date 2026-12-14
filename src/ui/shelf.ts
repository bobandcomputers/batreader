import path from 'node:path';
import { homedir } from 'node:os';
import type { LibraryEntry } from '../reader/library.js';
import { readingPercent, type ProgressRecord } from '../reader/persistence.js';
import { tail, truncVisual as fit, visualWidth } from '../util/text.js';
import { BAT_LOGO_WIDTH, batHeaderRows } from './logo.js';
import { padRow } from './overlay.js';
import { t } from './theme.js';

export interface ShelfBook extends LibraryEntry {
  title: string;
  percent?: number;
  marks: number;
}

export function oneLine(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim();
}

// Imports initially use the filename as the title. Keep publisher metadata verbatim.
function displayTitle(entry: LibraryEntry): string {
  const file = oneLine(path.parse(entry.url).name);
  const title = oneLine(entry.title ?? '');
  if (title && title !== file) return title;
  const clean = file
    .replace(/\s+\([\w.-]+\.[a-z]{2,}(?:,\s*[\w.-]+\.[a-z]{2,})*\)$/i, '')
    .replace(/\s+\((?:true\s*)?pdf\)/gi, '')
    .replace(/\s+@\w+$/, '')
    .replace(/_+/g, ' ').trim();
  return clean || file || 'Untitled';
}

export function shelfBook(entry: LibraryEntry, progress?: ProgressRecord): ShelfBook {
  const loc = progress?.location;
  const lines = loc?.sectionId ? progress?.sections?.[loc.sectionId]?.lines : undefined;
  const index = loc?.sectionIdx ?? entry.lastSectionIdx;
  return {
    ...entry,
    title: displayTitle(entry),
    author: oneLine(entry.author ?? ''),
    lastSectionIdx: index,
    percent: index !== undefined && entry.sections > 0
      ? readingPercent(entry.sections, index, loc?.lineOff ?? 0, lines ?? 0) : undefined,
    marks: progress?.bookmarks?.length ?? 0,
  };
}

export const orders = ['Recent', 'Title', 'Author'] as const;
export type Order = typeof orders[number];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function orderBooks(books: ShelfBook[], order: Order): ShelfBook[] {
  return [...books].sort((a, b) => {
    if (order === 'Recent') return b.lastOpenedAt - a.lastOpenedAt;
    if (order === 'Author') {
      const byAuthor = Number(!a.author) - Number(!b.author) || collator.compare(a.author ?? '', b.author ?? '');
      if (byAuthor) return byAuthor;
    }
    return collator.compare(a.title, b.title);
  });
}

/** Page size, arrow movement and cover decoding all use the same cell geometry. */
export function shelfLayout(cols: number, rows: number, count: number, list: boolean, screenReader = false) {
  const margin = cols >= 68 ? 2 : cols >= 24 ? 1 : 0;
  const width = Math.min(154, cols - margin * 2);
  const header = rows >= 27 ? 3 : rows >= 8 ? 2 : rows >= 3 ? 1 : 0;
  const footer = rows >= 27 ? 3 : rows >= 8 ? 2 : rows >= 2 ? 1 : 0;
  const details = rows >= 21 ? 3 : rows >= 12 ? 2 : rows >= 8 ? 1 : 0;
  const available = rows - header - footer - details;
  const canShowCovers = !screenReader && width >= 34 && available >= 10;
  const grid = canShowCovers && !list && count > 0;
  const columns = grid ? Math.max(1, Math.min(count, Math.floor(width / 19))) : 1;
  const cell = Math.min(34, Math.floor(width / columns));
  const shelves = Math.min(Math.ceil(count / columns), Math.max(1, Math.floor(available / 14)));
  const coverHeight = grid ? Math.min(20, Math.floor((cell - 4) * 0.8), Math.max(6, Math.floor(available / shelves) - 6)) : 0;
  const coverWidth = Math.round(coverHeight * 1.25);
  const page = grid ? columns * shelves : available;
  return { cols, rows, width, header, footer, details, available, canShowCovers, columns, cell, coverHeight, coverWidth, page };
}

export type ShelfLayout = ReturnType<typeof shelfLayout>;

export function center(text: string, width: number): string {
  const gap = Math.max(0, width - visualWidth(text));
  return padRow(' '.repeat(Math.floor(gap / 2)) + text, width);
}

export function hints(width: number, items: [string, string][]): string {
  let line = '';
  for (const [key, label] of items) {
    const next = (line ? '   ' : '') + t.highlight(key) + ' ' + t.text(label);
    if (visualWidth(line + next) <= width) line += next;
  }
  return line;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function ago(ts: number): string {
  const minutes = Math.floor((Date.now() - ts) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

function titleLines(title: string, width: number, limit: number): string[] {
  // Keep punctuation with its word. A short cover has no room for the
  // one-letter continuation a prose wrapper can leave under a long word.
  const lines: string[] = [];
  let line = '';
  for (const word of title.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && visualWidth(next) > width) {
      if (lines.length + 1 === limit) {
        const last = line.replace(/\s+(?:a|an|the|and|of|in|with|[·-])$/i, '').replace(/[….,\s-]+$/, '');
        lines.push(fit(last + '…', width));
        return lines;
      }
      lines.push(line);
      line = '';
    }
    line = line ? next : fit(word, width);
  }
  return [...lines, line];
}

// A cloth spine and a title page keep books without artwork recognizable in monochrome too.
function titleCover(book: ShelfBook, width: number, height: number): string[] {
  const color = [t.binding, t.cloth, t.linen][book.bookId.charCodeAt(0) % 3];
  const inner = width - 2;
  const compact = inner < 10;
  const lines = compact
    ? [fit(book.title.split(/\s+/, 2).map(word => graphemes.segment(word).containing(0)?.segment).join('').toUpperCase(), inner - 2)]
    : titleLines(book.title, inner - 1, height - 5);
  const start = Math.max(1, Math.floor((height - lines.length - 1) / 2));
  return Array.from({ length: height }, (_, row) => {
    let text = lines[row - start] ?? '';
    if (row === 0 || row === height - 1) text = '─'.repeat(inner - 2);
    if (row === height - 2) text = fit((!compact && book.author) || book.format.toUpperCase(), inner - 1);
    return color(' │' + center(text, inner));
  });
}

export function progressTrack(percent: number, width: number): string {
  const done = percent ? Math.max(1, Math.round(width * percent / 100)) : 0;
  return t.accent('━'.repeat(done)) + t.rule('─'.repeat(width - done));
}

function progress(book: ShelfBook, width: number): string {
  const label = book.percent === undefined ? 'Unread' : `${book.percent}%`;
  const format = book.format.toUpperCase();
  const bar = Math.min(12, width - format.length - label.length - 2);
  if (bar < 3 || book.percent === undefined) return t.secondary(`${format}  ${label}`);
  return t.secondary(format + ' ') + progressTrack(book.percent, bar) + t.accent(' ' + label);
}

function gridRows(books: ShelfBook[], cursor: number, layout: ShelfLayout, covers: Map<string, string[]>): string[] {
  const { width, columns, cell, coverWidth, coverHeight } = layout;
  const rows: string[] = [];
  for (let start = 0; start < books.length; start += columns) {
    if (start) rows.push('');
    const volumes = books.slice(start, start + columns).map((book, i) => {
      const selected = start + i === cursor;
      const image = covers.get(book.bookId) ?? titleCover(book, coverWidth, coverHeight);
      const [first, second = ''] = titleLines(book.title, cell - 3, 2);
      const title = selected ? t.highlight : t.text;
      return [
        ...image.map(row => center(row, cell)),
        (selected ? t.highlight : t.rule)('▀'.repeat(cell)),
        center(title((selected ? '▸ ' : '') + first), cell),
        center(title(second), cell),
        center(progress(book, cell - 3), cell),
      ];
    });
    for (let y = 0; y < coverHeight + 4; y++) {
      const atShelf = y === coverHeight;
      const blank = atShelf ? t.rule('▀'.repeat(cell)) : ' '.repeat(cell);
      const line = volumes.map(volume => volume[y]).join('') + blank.repeat(columns - volumes.length);
      rows.push(center(line, width));
    }
  }
  return rows;
}

function catalogRow(book: ShelfBook, selected: boolean, width: number): string {
  const author = width >= 62 ? Math.floor(width / 4) : 0;
  const pct = book.percent === undefined ? 'Unread' : `${book.percent}%`;
  const end = width >= 29 ? `  ${book.format.toUpperCase().padEnd(4)}  ${pct.padStart(6)}` : width >= 16 ? ` ${pct.padStart(6)}` : '';
  const left = (selected ? '▸ ' : '  ') + padRow(fit(book.title, width - author - end.length - 2), Math.max(0, width - author - end.length - 2));
  const by = author ? '  ' + padRow(fit(book.author ?? '', author - 2), author - 2) : '';
  return selected ? t.now(fit(left + by + end, width)) : t.text(fit(left, width)) + t.secondary(by + end);
}

function masthead(layout: ShelfLayout, books: ShelfBook[], order: Order, cursor: number): string {
  const { width, page, coverHeight, canShowCovers } = layout;
  const count = books.length;
  const brand = width >= 47 ? t.label('BATREADER') + '   ' : '';
  const name = t.text('My library');
  const total = `${count} book${count === 1 ? '' : 's'}`;
  const stats = count > page ? `${cursor + 1} of ${count}` : total;
  let left = brand + name;
  const right = count ? hints(width - visualWidth(left) - stats.length - 6, [
    ['r', order], ...(canShowCovers ? [['v', coverHeight ? 'List' : 'Shelf'] as [string, string]] : []),
  ]) : '';
  const room = width - visualWidth(right) - 2;
  if (visualWidth(left) + stats.length + 3 <= room) left += t.secondary(`   ${stats}`);
  const size = fileSize(books.reduce((sum, e) => sum + e.sizeBytes, 0));
  if (count && visualWidth(left) + size.length + 3 <= room) left += t.secondary(` · ${size}`);
  return width < 10 ? t.label(fit('Library', width)) : padRow(left, width - visualWidth(right)) + right;
}

function detailsFor(book: ShelfBook, width: number, height: number): string[] {
  if (!height) return [];
  const title = book.title + (book.author ? `  ·  ${book.author}` : '');
  const lines = height >= 3 && visualWidth(title) > width
    ? titleLines(title, width, 2).map(line => t.label(line)) : [t.label(fit(title, width))];
  if (height === 1) return lines;
  const index = (book.lastSectionIdx ?? 0) + 1;
  const position = width >= 32 ? `Section ${index} of ${book.sections}` : `${index}/${book.sections}`;
  const parts = [book.format.toUpperCase(), book.percent === undefined ? 'Unread' : `${book.percent}%`];
  if (book.percent !== undefined) parts.push(position);
  if (book.marks) parts.push(`${book.marks} bookmark${book.marks === 1 ? '' : 's'}`);
  parts.push(fileSize(book.sizeBytes), ago(book.lastOpenedAt));
  const separator = width >= 52 ? '  ·  ' : ' · ';
  while (parts.length > 2 && visualWidth(parts.join(separator)) > width) parts.pop();
  lines.push(t.secondary(fit(parts.join(separator), width)));
  if (lines.length < height) {
    const folder = oneLine(path.dirname(book.sourceUrl ?? book.url));
    const home = homedir();
    const pathLabel = folder === home || folder.startsWith(home + path.sep) ? '~' + folder.slice(home.length) : folder;
    lines.push(t.dimItalic(tail(`From ${pathLabel}`, width)));
  }
  return lines;
}

function commands(width: number, book: ShelfBook | undefined, grid: boolean): string {
  const action = book ? (book.percent === undefined ? 'Read' : 'Resume') : 'Browse';
  const main = book ? ` Enter ${action} ` : ' / Browse files ';
  const first = t.now(fit(main, width));
  const keys: [string, string][] = [];
  if (book) keys.push([grid ? '←→' : '↑↓', 'Move'], ['/', 'Browse']);
  keys.push(['i', 'Import'], ['t', 'Theme'], ['f', 'Folders']);
  keys.push(['q', 'Quit']);
  if (book) keys.push(['d', 'Delete']);
  const help = width >= main.length + 7 ? t.highlight('?') + t.text(' Help') : '';
  const gap = width < 60 ? ' ' : '   ';
  const rest = hints(width - main.length - visualWidth(help) - 2 * gap.length, keys);
  return padRow(first + (rest ? gap + rest : ''), width - visualWidth(help)) + help;
}

export function libraryRows(layout: ShelfLayout, books: ShelfBook[], cursor: number, order: Order,
  covers: Map<string, string[]>, loaded: boolean, notice: string, confirm: boolean): string[] {
  const { width, header, footer, details, available, cols, page, coverHeight } = layout;
  const selected = books[cursor];
  const start = Math.floor(cursor / page) * page;
  const visible = books.slice(start, start + page);
  const rule = t.rule('─'.repeat(width));
  const rows: string[] = [];
  if (header === 3) rows.push('');
  if (header) rows.push(masthead(layout, books, order, cursor));
  if (header >= 2) rows.push(rule);

  let body: string[];
  if (!loaded) body = [center(t.secondary(fit('Loading library…', width)), width)];
  else if (!selected) {
    const logo = width >= BAT_LOGO_WIDTH && available >= 15 ? [...batHeaderRows(width).map(row => padRow(row, width)), ''] : [];
    body = [...logo, center(t.label(fit('Your shelf is empty', width)), width)];
    if (available >= 3) body.push('', center(t.text(fit('/ Browse local books    i Import a file', width)), width));
  } else if (coverHeight) body = gridRows(visible, cursor - start, layout, covers);
  else body = visible.map((book, i) => catalogRow(book, i + start === cursor, width));
  const top = coverHeight || !selected ? Math.max(0, Math.floor((available - body.length) / 2)) : 0;
  rows.push(...Array<string>(top).fill(''), ...body);
  while (rows.length < header + available) rows.push('');
  if (selected) rows.push(...detailsFor(selected, width, details));
  while (rows.length < header + available + details) rows.push('');
  if (footer >= 2) rows.push(rule);
  if (footer) rows.push(commands(width, selected, !!coverHeight));
  if (footer === 3) rows.push('');
  if (notice || confirm) {
    const message = confirm ? 'Delete the saved copy and reading progress?' : oneLine(notice);
    rows[Math.max(0, layout.rows - footer - 1)] = (confirm ? t.error : t.warning)(fit(message, width));
    if (confirm && footer) rows[layout.rows - footer + Number(footer >= 2)] = t.error(fit('d Delete    Esc Cancel', width));
  }
  return rows.map(row => center(row, cols));
}
