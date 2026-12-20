/**
 * App root — library (first screen) → reader. batreader is a local book
 * reader: everything it shows is already on disk. Failures degrade to themed
 * notes, never crash.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Box, Text, useApp, useWindowSize } from 'ink';
import { t } from './ui/theme.js';
import { truncVisual } from './util/text.js';
import { oneLine } from './ui/shelf.js';
import { Spinner } from './ui/spinner.js';
import { loadPrefs } from './reader/prefs.js';
import { setActiveTheme, getThemeName, currentBg } from './ui/theme.js';
import { Reader } from './ui/reader.js';
import { Library } from './ui/library.js';
import { openForReading, type OpenResult } from './reader/open.js';
import { syncLibraryProgress, type LibraryEntry } from './reader/library.js';

export interface AppProps {}

type Phase =
  | { kind: 'library' }
  | { kind: 'loading-reader'; title?: string }
  | { kind: 'reader'; open: OpenResult; lastSectionIdx?: number };

export function App(): React.ReactElement {
  // Ink owns the teardown: exit() unmounts, restores the terminal and lets
  // the process end — returning an empty Box keeps the event loop alive forever
  // (raw stdin + the mouse router never release it).
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [phase, setPhase] = useState<Phase>({ kind: 'library' });
  const [note, setNote] = useState('');
  // the library's theme picker repaints live — the app root's wrapper Box
  // carries the background, so it must re-render with the new palette
  const [, setUiTick] = useState(0);

  // apply the saved theme app-wide (library screen included), then launch
  useEffect(() => {
    void (async () => {
      const prefs = await loadPrefs();
      // the user's saved pick only — no system detection; without one the
      // light default stays active
      if (prefs.theme && prefs.theme !== 'auto' && setActiveTheme(prefs.theme)) setUiTick((x) => x + 1);
    })();
    const timer = setInterval(() => {
      void loadPrefs().then(prefs => {
        if (prefs.theme && prefs.theme !== getThemeName() && setActiveTheme(prefs.theme)) setUiTick(x => x + 1);
      });
    }, 2_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // guide §14: understandable failure language — format vs size vs access
  const friendlyOpenError = (raw: string): string => {
    if (/too_large|80 MB/.test(raw)) return 'the file exceeds the 80 MB safety limit';
    if (/no extractable text|scanned/.test(raw)) return 'no readable text found (scanned PDF?) — open it and use opt-in OCR';
    if (/unsupported content kind|invalid or unreadable|Could not parse/.test(raw)) return 'this file format could not be parsed';
    if (/not found/.test(raw)) return 'the book file could not be found';
    if (/local files only/.test(raw)) return 'batreader opens local files — import the book instead (i in the library)';
    return raw.slice(0, 140);
  };

  const openBook = useCallback(async ({ url: path, bookId, title, lastSectionIdx }: LibraryEntry) => {
    setNote('');
    setPhase({ kind: 'loading-reader', title });
    try {
      const open = await openForReading(bookId, path);
      if (!open.doc.meta.title || open.doc.meta.title === path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '')) {
        open.doc.meta.title = title;
      }
      setPhase({ kind: 'reader', open, lastSectionIdx });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      setNote(`couldn't open this book — ${friendlyOpenError(raw)}`);
      setPhase({ kind: 'library' });
    }
  }, []);

  if (phase.kind === 'loading-reader') {
    return (
      <Box flexDirection="column" backgroundColor={currentBg()} width={columns} height={rows} alignItems="center" justifyContent="center">
        <Text>{t.label(truncVisual(oneLine(phase.title ?? 'BATREADER'), columns - 4))}</Text>
        <Spinner label="Opening book…" />
      </Box>
    );
  }

  if (phase.kind === 'reader') {
    return (
      <Reader
        doc={phase.open.doc}
        backToLibrary
        fingerprint={phase.open.fingerprint}
        lastSectionIdx={phase.lastSectionIdx}
        onExit={() => {
          syncLibraryProgress(phase.open.doc.bookId);
          setPhase({ kind: 'library' });
        }}
      />
    );
  }

  // library
  return (
    <Box flexDirection="column" backgroundColor={currentBg()} width="100%">
      <Library
        onRead={openBook}
        onExit={() => exit()}
        initialNotice={note}
        onThemeChanged={() => setUiTick((x) => x + 1)}
      />
    </Box>
  );
}
