import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput, useIsScreenReaderEnabled, useWindowSize, type Key } from 'ink';
import { execFile } from 'node:child_process';
import { flushLibraryWrites, loadLibrary, removeLibrary, type LibraryEntry } from '../reader/library.js';
import { loadAllProgress } from '../reader/persistence.js';
import { importLocalBook } from '../reader/import.js';
import { filenameMatches, loadScanFolders, scanAllLocalBooks, toggleScanFolder, type LocalBookHit } from '../reader/local-scan.js';
import { tail, truncVisual as fit, visualWidth } from '../util/text.js';
import { useCovers } from './covers.js';
import { printableChunk } from './input-text.js';
import { LibraryWindow, windowSize } from './library-window.js';
import { padRow } from './overlay.js';
import { shortcutRows } from './shortcuts.js';
import {
  fileSize, hints, libraryRows, oneLine, orderBooks, orders, shelfBook, shelfLayout,
  type Order, type ShelfBook,
} from './shelf.js';
import { currentBg, t } from './theme.js';
import { ThemePicker } from './theme-picker.js';

export interface LibraryProps {
  onRead: (entry: LibraryEntry) => void;
  onExit: () => void;
  onThemeChanged?: () => void;
  initialNotice?: string;
}

type Mode = 'shelf' | 'import' | 'local' | 'folder' | 'theme' | 'keys';

async function readShelf(): Promise<ShelfBook[]> {
  await flushLibraryWrites();
  const [lib, progress] = await Promise.all([loadLibrary(), loadAllProgress()]);
  return Object.values(lib).map(entry => shelfBook(entry, progress[entry.bookId]));
}

export function Library({ onRead, onExit, onThemeChanged, initialNotice = '' }: LibraryProps): React.ReactElement {
  const { columns: cols, rows } = useWindowSize();
  const screenReader = useIsScreenReaderEnabled();
  const [books, setBooks] = useState<ShelfBook[]>();
  const [order, setOrder] = useState<Order>('Recent');
  const [list, setList] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [mode, setMode] = useState<Mode>('shelf');
  const [buf, setBuf] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState(initialNotice);
  const [busy, setBusy] = useState(false);
  const [scanHits, setScanHits] = useState<LocalBookHit[]>();
  const [scanIdx, setScanIdx] = useState(0);
  const [folders, setFolders] = useState<string[]>([]);
  const [keyScroll, setKeyScroll] = useState(0);

  useEffect(() => {
    let active = true;
    void readShelf().then(entries => { if (active) setBooks(entries); }).catch(() => {
      if (active) { setBooks([]); setNotice('Could not load your library. Check the saved library file.'); }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    if (mode === 'local') {
      void scanAllLocalBooks().then(hits => { if (active) setScanHits(hits); }).catch(() => {
        if (active) { setScanHits([]); setNotice('Could not scan your folders.'); }
      });
    }
    if (mode === 'folder') void loadScanFolders().then(paths => { if (active) setFolders(paths); });
    return () => { active = false; };
  }, [mode]);

  const entries = useMemo(() => orderBooks(books ?? [], order), [books, order]);
  const layout = shelfLayout(cols, rows, entries.length, list, screenReader);
  const { page, columns, coverWidth, coverHeight } = layout;
  const start = Math.floor(cursor / page) * page;
  const covers = useCovers(entries, start, page, coverWidth, coverHeight);
  const selected = entries[cursor];
  const win = windowSize(cols, rows, mode === 'local' ? 96 : mode === 'keys' ? 76 : 70);
  const help = mode === 'keys' ? keyLines(win.inner) : [];
  const lastHelp = Math.max(0, help.length - win.capacity);
  const scroll = Math.min(keyScroll, lastHelp);
  const hits = useMemo(() => {
    if (!scanHits || mode !== 'local') return [];
    return buf.trim() ? scanHits.filter(hit => filenameMatches(hit.title, buf)) : scanHits;
  }, [scanHits, mode, buf]);
  const localPage = Math.max(1, win.capacity - (win.capacity >= 3 ? 2 : 1));

  async function importFile(file: string, open: boolean): Promise<void> {
    setBusy(true);
    setNotice('Importing book…');
    try {
      const report = await importLocalBook(file);
      const result = report.imported[0];
      if (!result) {
        setNotice(`Import failed. ${report.failed[0]?.reason ?? 'Check the file path.'}`);
        return;
      }
      const next = await readShelf();
      const sorted = orderBooks(next, order);
      const index = sorted.findIndex(entry => entry.bookId === result.bookId);
      setBooks(next);
      setCursor(Math.max(0, index));
      setMode('shelf');
      setNotice(`Imported “${sorted[index]?.title ?? result.title}”`);
      if (open && sorted[index]) onRead(sorted[index]);
    } catch {
      setNotice('Import failed. Check that you can read the file and write to the library.');
    } finally { setBusy(false); }
  }

  async function deleteBook(book: ShelfBook): Promise<void> {
    setBusy(true);
    try {
      await removeLibrary(book.bookId);
      const next = await readShelf();
      setBooks(next);
      setCursor(Math.min(cursor, Math.max(0, next.length - 1)));
      setNotice(`Removed “${book.title}”`);
    } catch { setNotice('Could not remove this book. Check library permissions.'); }
    finally { setBusy(false); }
  }

  function pathInput(input: string, key: Key): void {
    setNotice('');
    if (key.escape) {
      if (mode === 'local' && buf) { setBuf(''); setScanIdx(0); return; }
      setMode('shelf');
      return;
    }
    if (mode === 'local') {
      const move = (by: number): void => setScanIdx(i => Math.max(0, Math.min(hits.length - 1, i + by)));
      if (key.upArrow || key.pageUp) return move(key.pageUp ? -localPage : -1);
      if (key.downArrow || key.pageDown) return move(key.pageDown ? localPage : 1);
      if (key.return) {
        const hit = hits[scanIdx];
        if (hit) void importFile(hit.path, true);
        return;
      }
    }
    if (key.return) {
      if (!buf.trim()) { setNotice('Enter a path first.'); return; }
      if (mode === 'import') { void importFile(buf.trim(), false); return; }
      setBusy(true);
      void toggleScanFolder(buf).then(result => {
        setFolders(result.folders);
        setBuf('');
        setNotice(`${result.added ? 'Added' : 'Removed'} ${result.folder}`);
      }).catch(() => setNotice('Could not update the scan folders.')).finally(() => setBusy(false));
      return;
    }
    if (key.backspace || key.delete) { setBuf(s => [...s].slice(0, -1).join('')); setScanIdx(0); return; }
    const chunk = printableChunk(input);
    if (chunk && !key.ctrl && !key.meta) { setBuf(s => s + chunk); setScanIdx(0); }
  }

  useInput((input, key) => {
    if (busy || mode === 'theme') return;
    if (mode === 'keys') {
      if (input === '?' || input === 'q' || key.escape) { setMode('shelf'); return; }
      if (key.upArrow || input === 'k' || key.pageUp) setKeyScroll(Math.max(0, scroll - (key.pageUp ? win.capacity : 1)));
      if (key.downArrow || input === 'j' || key.pageDown) setKeyScroll(Math.min(lastHelp, scroll + (key.pageDown ? win.capacity : 1)));
      return;
    }
    if (mode !== 'shelf') return pathInput(input, key);
    setNotice('');
    setConfirm(false);
    if (confirm && key.escape) return;
    if (input === 'q' || key.escape) return onExit();
    if (input === '?') { setKeyScroll(0); setMode('keys'); return; }
    if (input === 't' || input === 'T') { setMode('theme'); return; }
    if (input === '/' || input === 's' || input === 'l') {
      setScanHits(undefined);
      setScanIdx(0);
      setBuf('');
      setMode('local');
      return;
    }
    if (input === 'i' || input === 'f') { setMode(input === 'i' ? 'import' : 'folder'); setBuf(''); return; }
    if (!selected) return;
    const max = entries.length - 1;
    const move = (by: number): void => setCursor(i => Math.max(0, Math.min(max, i + by)));
    const vertical = entries.length > columns ? columns : 1;
    if (key.upArrow || key.downArrow) return move(key.upArrow ? -vertical : vertical);
    if (key.leftArrow || input === 'k' || (key.tab && key.shift)) return move(-1);
    if (key.rightArrow || input === 'j' || key.tab) return move(1);
    if (key.pageUp || key.pageDown) return move(key.pageUp ? -page : page);
    if (key.home || key.end) { setCursor(key.home ? 0 : max); return; }
    if (key.return) return onRead(selected);
    if (input === 'v' && layout.canShowCovers) { setList(v => !v); return; }
    if (input === 'r') {
      const next = orders[(orders.indexOf(order) + 1) % orders.length];
      setCursor(orderBooks(books!, next).indexOf(selected));
      setOrder(next);
      return;
    }
    if (input === 'o') {
      openOriginal(selected.sourceUrl ?? selected.url, () => setNotice('Could not open the original file. Enter opens the saved copy.'));
      return;
    }
    if (input === 'd') {
      if (confirm) void deleteBook(selected);
      else setConfirm(true);
    }
  });

  if (screenReader && mode === 'shelf') {
    const catalog = entries.slice(start, start + page).map((book, i) => {
      const position = book.percent === undefined ? 'Unread' : `${book.percent}%, section ${(book.lastSectionIdx ?? 0) + 1} of ${book.sections}`;
      const name = book.author ? `${book.title} by ${book.author}` : book.title;
      return `${start + i === cursor ? 'Selected, ' : ''}${name}, ${book.format.toUpperCase()}, ${position}`;
    });
    const heading = !books ? 'Loading library' : selected
      ? `My library, book ${cursor + 1} of ${entries.length}, sorted by ${order}` : 'Your shelf is empty';
    const action = confirm ? 'Press d to delete the saved copy and progress, or Esc to cancel.'
      : selected ? 'Up or down to move, Enter to read, r to sort, ? for help.' : '/ to browse, i to import, ? for help.';
    return <Text>{[heading, ...catalog, oneLine(notice), action].filter(Boolean).join('\n')}</Text>;
  }

  const bg = libraryRows(layout, entries, cursor, order, covers, !!books, mode === 'shelf' ? notice : '', confirm);
  if (mode === 'theme') {
    return <ThemePicker cols={cols} bg={bg} onChanged={() => onThemeChanged?.()} onDone={() => setMode('shelf')} />;
  }
  if (mode === 'shelf') {
    return <Box flexDirection="column" backgroundColor={currentBg()} width={cols}>
      {bg.map((row, i) => <Text key={i}>{row}</Text>)}
    </Box>;
  }
  const { width, inner, capacity } = win;
  const popup = (title: string, lines: string[], footer: string): React.ReactElement => (
    <LibraryWindow bg={bg} cols={cols} width={width} title={title} lines={lines.slice(0, capacity)} footer={footer} />
  );
  if (mode === 'keys') {
    const footer = hints(inner, [['Esc/?', 'Close'], ['↑↓', 'Scroll'], ['PgUp/PgDn', 'Page']]);
    const range = lastHelp ? `   ${scroll + 1}–${Math.min(help.length, scroll + capacity)}/${help.length}` : '';
    return popup('ALL LIBRARY KEYS', help.slice(scroll), footer + (visualWidth(footer + range) <= inner ? t.secondary(range) : ''));
  }

  const field = (label: string): string => {
    const prefix = inner >= 16 ? `${label}  ` : '';
    return t.label(prefix) + t.highlight(tail(buf, inner - prefix.length - 1) + '▌');
  };
  const message = t.warning(fit(oneLine(notice), inner));
  if (mode === 'local') {
    const lines = [field('Filter')];
    const start = Math.max(0, Math.min(scanIdx - Math.min(2, localPage - 1), hits.length - localPage));
    if (!scanHits) lines.push(t.secondary(fit('Scanning local folders…', inner)));
    else if (!hits.length) lines.push(t.secondary(fit(buf ? 'No matches. Esc clears the filter.' : 'No books found. Press Esc, then f to add a folder.', inner)));
    else {
      hits.slice(start, start + localPage).forEach((hit, i) => {
        const chosen = start + i === scanIdx;
        const meta = inner >= 26 ? `  ${hit.ext.slice(1).toUpperCase().padEnd(4)}  ${fileSize(hit.sizeBytes).padStart(8)}` : '';
        const title = (chosen ? '▸ ' : '  ') + fit(oneLine(hit.title), inner - meta.length - 2);
        lines.push((chosen ? t.now : t.text)(padRow(title, inner - meta.length) + meta));
      });
      if (capacity >= 3) lines.push(t.secondary(tail(oneLine(hits[scanIdx].path), inner)));
    }
    if (capacity === 1) lines.shift();
    const count = capacity === 1 ? `  ${buf}` : scanHits ? `   ${hits.length} found` : '';
    return popup('Local books' + count, lines, message || hints(inner, [
      ['Esc', buf ? 'Clear' : 'Back'], ['Enter', 'Import & read'], ['↑↓', 'Move'], ['Type', 'to filter'],
    ]));
  }
  const importing = mode === 'import';
  const lines = [field(importing ? 'File' : 'Folder')];
  if (importing) lines.push(t.secondary(fit('TXT, EPUB, PDF, HTML or Markdown', inner)));
  else {
    lines.push(t.secondary(fit('Always scanned: Downloads, Documents, Desktop', inner)));
    for (const folder of folders) lines.push(t.text(tail(oneLine(folder), inner)));
  }
  return popup(importing ? 'Import a book' : 'Scan folders', lines, message || hints(inner, [
    ['Esc', 'Back'], ['Enter', importing ? 'Import' : 'Add or remove folder'],
  ]));
}

function keyLines(width: number): string[] {
  return shortcutRows([
    ['MY LIBRARY', [
      ['Enter', 'Read or resume the selected book'],
      ['← → / k j', 'Previous or next book'],
      ['↑ ↓', 'Move between rows or along a single shelf'],
      ['Tab / Shift+Tab', 'Next or previous book'],
      ['PgUp / PgDn', 'Previous or next page'],
      ['Home / End', 'First or last book'],
      ['v', 'Switch between shelf and list if both fit'],
      ['r', 'Sort by recent, title or author'],
      ['o', 'Open the original file'],
      ['d d', 'Delete saved copy and progress (Esc cancels)'],
      ['q / Esc', 'Quit batreader'],
    ]],
    ['LOCAL BOOKS', [
      ['/ · s · l', 'Browse local files and type to filter'],
      ['Enter', 'Import and read the selected file'],
      ['i', 'Import a local file by path'],
      ['f', 'Add or remove a scan folder by path'],
    ]],
    ['THEME AND HELP', [
      ['t / T', 'Preview themes. Enter saves, Esc reverts.'],
      ['?', 'Show or close these shortcuts'],
      ['In the reader', 'Press ? for reading shortcuts'],
    ]],
  ], width);
}

function openOriginal(url: string, onError: () => void): void {
  if (!url) return onError();
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/s', '/c', 'start', '', url] : [url];
  execFile(opener, args, error => { if (error) onError(); });
}
