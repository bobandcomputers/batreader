/**
 * Library — the app's first screen. Every book opened once is listed here
 * with its reading position; ⏎ resumes instantly from the local copy (no
 * re-download), d removes book + cache + progress, / starts a new search.
 */

import React, { useEffect, useState } from 'react';
import { Box, Text, useInput, type Key } from 'ink';
import { execFile } from 'node:child_process';
import { loadLibrary, removeLibrary, type LibraryEntry } from '../reader/library.js';
import { loadAllProgress } from '../reader/persistence.js';
import { importLocalBook } from '../reader/import.js';
import { printableChunk } from './input-text.js';
import { Spinner } from './spinner.js';
import { t, fn } from './theme.js';

export interface LibraryProps {
  onRead: (entry: LibraryEntry) => void;
  onSearch: (query: string) => void;
  onExit: () => void;
}

type Mode = 'list' | 'input' | 'import';

export function Library({ onRead, onSearch, onExit }: LibraryProps): React.ReactElement {
  const cols = (): number => process.stdout.columns ?? 100;
  const rows = (): number => process.stdout.rows ?? 40;
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [mode, setMode] = useState<Mode>('list');
  const [buf, setBuf] = useState('');
  const [confirmIdx, setConfirmIdx] = useState<number | null>(null);
  const [notice, setNotice] = useState('');

  const reload = (): void => {
    void (async () => {
      const lib = await loadLibrary();
      const progress = await loadAllProgress();
      const list = Object.values(lib)
        .map((e) => ({ ...e, lastSectionIdx: progress[e.bookId]?.location.sectionIdx ?? e.lastSectionIdx }))
        .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
      setEntries(list);
      setLoaded(true);
      setCursor((c) => Math.min(c, Math.max(0, list.length - 1)));
    })();
  };

  useEffect(reload, []);

  useInput((input, key) => {
    if (mode === 'input') return inputMode(input, key);
    if (mode === 'import') return importMode(input, key);
    const max = Math.max(0, entries.length - 1);
    if (input === 'q' || key.escape) return onExit();
    if (key.upArrow || input === 'k') { setCursor((c) => Math.max(0, c - 1)); setConfirmIdx(null); return; }
    if (key.downArrow || input === 'j') { setCursor((c) => Math.min(max, c + 1)); setConfirmIdx(null); return; }
    if (key.pageUp) { setCursor((c) => Math.max(0, c - listH())); return; }
    if (key.pageDown) { setCursor((c) => Math.min(max, c + listH())); return; }
    if (key.return && entries[cursor]) return onRead(entries[cursor]);
    if (input === '/' || input === 's') { setMode('input'); setBuf(''); return; }
    if (input === 'i') { setMode('import'); setBuf(''); return; }
    if (input === 'o' && entries[cursor]) { openBrowser(entries[cursor].sourceUrl); return; }
    if (input === 'd' && entries[cursor]) {
      const entry = entries[cursor];
      if (confirmIdx === cursor) {
        setConfirmIdx(null);
        void (async () => {
          await removeLibrary(entry.bookId);
          setNotice(`removed “${trunc(entry.title ?? entry.url, 40)}” — cached copy and progress deleted`);
          reload();
        })();
      } else {
        setConfirmIdx(cursor);
        setNotice(`press d again to delete “${trunc(entry.title ?? entry.url, 40)}” (removes cached copy + progress)`);
      }
      return;
    }
    setConfirmIdx(null);
  });

  function inputMode(input: string, key: Key): void {
    if (key.escape) { setMode('list'); return; }
    if (key.backspace || key.delete) { setBuf((b) => b.slice(0, -1)); return; }
    if (key.return) {
      if (buf.trim()) onSearch(buf.trim());
      return;
    }
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
    const chunk = printableChunk(input);
    if (chunk && !key.ctrl && !key.meta) setBuf((b) => b + chunk);
  }

  function importMode(input: string, key: Key): void {
    if (key.escape) { setMode('list'); return; }
    if (key.backspace || key.delete) { setBuf((b) => b.slice(0, -1)); return; }
    if (key.return) {
      const p = buf.trim();
      if (!p) return;
      void (async () => {
        setNotice(`importing ${p}…`);
        const report = await importLocalBook(p);
        if (report.imported.length) {
          setNotice(`imported “${report.imported[0]!.title}” — it now reads offline, even if the original file moves`);
          setBuf('');
          setMode('list');
          reload();
        } else {
          setNotice(`import failed: ${report.failed[0]?.reason ?? 'unknown error'}`);
        }
      })();
      return;
    }
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return;
    const chunk = printableChunk(input);
    if (chunk && !key.ctrl && !key.meta) setBuf((b) => b + chunk);
  }

  function listH(): number {
    return Math.max(4, rows() - 10);
  }

  const sel = entries[cursor];
  const totalMb = entries.reduce((n, e) => n + e.sizeBytes, 0) / (1024 * 1024);
  const width = Math.max(40, Math.min(110, cols() - 4));

  return (
    <Box flexDirection="column">
      <Text> </Text>
      <Text>{fn.field('LIBRARY', t.secondary(`${entries.length} book${entries.length === 1 ? '' : 's'} · ${totalMb.toFixed(1)} MB saved locally`))}</Text>
      <Text>{t.rule('·'.repeat(width))}</Text>
      {notice && <Text>{t.warning(` ${notice}`)}</Text>}
      {!loaded && <Spinner label="loading library" />}
      {loaded && entries.length === 0 && (
        <>
          <Text>{t.secondary(' no books yet — everything you open is saved here for instant re-reading')}</Text>
          <Text>{t.dim(' press / to search for your first book · q quits')}</Text>
        </>
      )}
      {entries.slice(winStart(), winStart() + listH()).map((e, i) => {
        const abs = winStart() + i;
        const label = `${trunc(e.title ?? e.url, Math.max(20, width - 42))}  ${t.secondary(trunc(e.author ?? '—', 18))}  ${progressTxt(e)}  ${t.dim(ago(e.lastOpenedAt))}`;
        return (
          <Text key={e.bookId}>
            {abs === cursor ? t.now(` ▸ ${label}`) : `   ${label}`}
            {confirmIdx === abs ? t.error('  ← d again deletes') : ''}
          </Text>
        );
      })}
      {loaded && entries.length > 0 && <Text>{t.rule('·'.repeat(width))}</Text>}
      {mode === 'input'
        ? (
            <>
              <Text>{fn.field('QUERY', t.highlight(buf + '▌'))}</Text>
              <Text>{t.dim(' title · `title by author` · ISBN · ⏎ search · esc back')}</Text>
            </>
          )
        : mode === 'import'
          ? (
              <>
                <Text>{fn.field('IMPORT', t.highlight(buf + '▌'))}</Text>
                <Text>{t.dim(' path to a .txt .epub .pdf .html .md file · ⏎ import · esc back')}</Text>
              </>
            )
          : (
              <Text>{t.dim(' ⏎ read/resume · d delete · o open source · / search · i import book · j/k move · q quit')}</Text>
            )}
      {sel && mode === 'list' && <Text>{t.dimItalic(` ${sel.format} · ${trunc(sel.url, Math.max(20, width - 14))}`)}</Text>}
    </Box>
  );

  function winStart(): number {
    return Math.max(0, Math.min(cursor - 2, Math.max(0, entries.length - listH())));
  }
}

function progressTxt(e: LibraryEntry): string {
  if (e.sections > 0 && e.lastSectionIdx !== undefined && e.lastSectionIdx > 0) {
    const pct = Math.min(100, Math.round((e.lastSectionIdx / e.sections) * 100));
    return t.accent(`sec ${e.lastSectionIdx + 1}/${e.sections} (${pct}%)`);
  }
  return t.dim(e.sections ? `sec 1/${e.sections} (0%)` : '');
}

function ago(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  const [v, u] = s < 60 ? [Math.floor(s), 's'] : s < 3600 ? [Math.floor(s / 60), 'm'] : s < 86400 ? [Math.floor(s / 3600), 'h'] : [Math.floor(s / 86400), 'd'];
  return `${v}${u} ago`;
}

function trunc(s: string, n: number): string {
  return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s;
}

function openBrowser(url: string): void {
  try {
    // execFile passes the URL as an argv entry — no shell interpolation of untrusted provider data
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    execFile(opener, [url], () => undefined);
  } catch { /* best-effort */ }
}
