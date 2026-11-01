/**
 * App root — library (first screen) → live search → results → reader.
 * Results stream in live: the pool appears as providers report, rows
 * re-verify and re-order in place, and grabbing a book (⏎) stops the search
 * immediately. Phase machine; failures degrade to themed notes, never crash.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { runSearchLive, type SearchOutcome, type ProgressEvent, type LiveStats } from './run-search.js';
import { parseQuery } from './normalize.js';
import { t, fn } from './ui/theme.js';
import { Spinner } from './ui/spinner.js';
import { loadPrefs } from './reader/prefs.js';
import { setActiveTheme, defaultThemeForTerminal } from './ui/theme.js';
import { ResultList } from './ui/result-list.js';
import { Reader } from './ui/reader.js';
import { Library } from './ui/library.js';
import { openForReading, type OpenResult } from './reader/open.js';
import { syncLibraryProgress } from './reader/library.js';
import type { RankedResult } from './rank/types.js';

export interface AppProps {
  query?: string;
  profile?: 'fast' | 'balanced' | 'exhaustive';
}

type ReturnTo = 'library' | 'results';
type Phase =
  | { kind: 'library' }
  | { kind: 'search'; query: string }
  | { kind: 'results'; outcome?: SearchOutcome }
  | { kind: 'loading-reader'; url: string; bookId: string; returnTo: ReturnTo }
  | { kind: 'reader'; open: OpenResult; returnTo: ReturnTo }
  | { kind: 'exit' };

export function App({ query: initialQuery, profile }: AppProps): React.ReactElement {
  const [phase, setPhase] = useState<Phase>(initialQuery ? { kind: 'search', query: initialQuery } : { kind: 'library' });
  const [outcomeState, setOutcomeKeepAlive] = useState<SearchOutcome | undefined>(undefined);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [live, setLive] = useState<LiveStats | undefined>(undefined);
  const [note, setNote] = useState('');
  const [libTick, setLibTick] = useState(0);
  const [lastQuery, setLastQuery] = useState('');
  const outcomeRef = useRef<SearchOutcome | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const grabbedRef = useRef(false);
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  const startSearch = useCallback(async (q: string, returnTo: ReturnTo) => {
    setEvents([]);
    setNote('');
    setLive(undefined);
    setLastQuery(q);
    grabbedRef.current = false;
    const ac = new AbortController();
    abortRef.current = ac;
    setPhase({ kind: 'search', query: q });

    const stub = (ranked: RankedResult[]): SearchOutcome => ({
      query: parseQuery(q),
      ranked,
      truncated: false,
      coverage: { stoppedBy: 'searching', durationMs: 0, queriesExecuted: 0, requestCount: 0, notes: [], providers: [], rawCandidates: ranked.length },
      uniqueCandidates: ranked.length,
      verifiedCount: 0,
      eligibleCount: ranked.filter((r) => r.eligible).length,
    });

    try {
      await runSearchLive(q, {
        profile,
        signal: ac.signal,
        onProgress: (e) => setEvents((prev) => [...prev.slice(-8), e]),
        onPool: (ranked, stats) => {
          const outcome = stub(ranked);
          outcomeRef.current = outcome;
          setOutcomeKeepAlive(outcome);
          setLive(stats);
          setPhase({ kind: 'results', outcome });
        },
        onUpdate: (ranked, stats) => {
          const prev = outcomeRef.current;
          if (!prev) return;
          const next = { ...prev, ranked, verifiedCount: Math.max(prev.verifiedCount, stats.verified) };
          outcomeRef.current = next;
          setOutcomeKeepAlive(next);
          setLive(stats);
        },
        onDone: (outcome, aborted) => {
          outcomeRef.current = outcome;
          setOutcomeKeepAlive(outcome);
          abortRef.current = null;
          // grabbing a book already moved us to the reader — don't yank back
          if (aborted || grabbedRef.current) { setLive(undefined); return; }
          setLive(undefined);
          setPhase({ kind: 'results', outcome });
        },
      });
    } catch (e) {
      setEvents([]);
      setNote(`search failed: ${e instanceof Error ? e.message : String(e)}`);
      setPhase({ kind: 'results', outcome: undefined });
    }
  }, [profile]);

  // apply the saved theme app-wide (library screen included), then launch
  useEffect(() => {
    void (async () => {
      const prefs = await loadPrefs();
      if (prefs.theme === 'auto') setActiveTheme(defaultThemeForTerminal());
      else if (prefs.theme) setActiveTheme(prefs.theme);
    })();
    if (initialQuery) void startSearch(initialQuery, 'results');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // abort an in-flight search; inert in every other phase
  useInput((input, key) => {
    if (phaseRef.current.kind !== 'search') return;
    if (input === 'q' || key.escape) {
      abortRef.current?.abort();
      process.exit(0);
    }
  });

  const stopSearch = useCallback((): void => {
    grabbedRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    setLive(undefined);
  }, []);

  // guide §14: understandable failure language — network vs format vs size vs access
  const friendlyOpenError = (raw: string): string => {
    if (/private_host/.test(raw)) return 'that source is unreachable from your network (blocked or non-public address)';
    if (/timeout/.test(raw)) return 'the source took too long to respond — try again';
    if (/too_large|80 MB/.test(raw)) return 'the file exceeds the 80 MB safety limit';
    if (/no extractable text|scanned/.test(raw)) return 'no readable text found (scanned PDF?) — open it and use opt-in OCR';
    if (/unsupported content kind|invalid or unreadable|Could not parse/.test(raw)) return 'this file format could not be parsed';
    if (/not found/.test(raw)) return 'the book file or page could not be found';
    if (/network|fetch failed|dns_error/.test(raw)) return 'could not reach the source — check your connection or proxy';
    return raw.slice(0, 140);
  };

  const openBook = useCallback(async (url: string, bookId: string, returnTo: ReturnTo) => {
    setPhase({ kind: 'loading-reader', url, bookId, returnTo });
    try {
      const open = await openForReading(bookId, url, {});
      setPhase({ kind: 'reader', open, returnTo });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      setNote(`couldn't open this book — ${friendlyOpenError(raw)}`);
      if (returnTo === 'library') setPhase({ kind: 'library' });
      else setPhase({ kind: 'search', query: lastQuery });
    }
  }, [lastQuery]);

  if (phase.kind === 'exit') return <Box />;

  if (phase.kind === 'library') {
    return (
      <Library
        key={libTick}
        onRead={(entry) => void openBook(entry.url, entry.bookId, 'library')}
        onSearch={(q) => void startSearch(q, 'library')}
        onExit={() => setPhase({ kind: 'exit' })}
      />
    );
  }

  if (phase.kind === 'search') {
    return (
      <Box flexDirection="column">
        <Text>{fn.field('QUERY', phase.query)}</Text>
        <Box flexDirection="row">
          <Text>{fn.field('ENGINE', '')}</Text>
          <Spinner label="searching catalogs + open web" />
        </Box>
        {events.map((e, i) => (
          <Text key={i}>{e.phase === 'verify'
            ? fn.meter(e.done ?? 0, e.total ?? 1, 26, 'verify')
            : e.phase === 'search'
              ? fn.field('SEARCH', t.secondary(e.label ?? '…'))
              : fn.field('PHASE', t.secondary(e.phase))}</Text>
        ))}
        <Text>{t.dim(' q abort')}</Text>
      </Box>
    );
  }

  if (phase.kind === 'loading-reader') {
    return (
      <Box flexDirection="row">
        <Text>{fn.field('READER', '')}</Text>
        <Spinner label="opening book" />
      </Box>
    );
  }

  if (phase.kind === 'reader') {
    return (
      <Reader
        doc={phase.open.doc}
        fingerprint={phase.open.fingerprint}
        onExit={() => {
          if (phase.returnTo === 'library') {
            syncLibraryProgress(phase.open.doc.bookId);
            setLibTick((x) => x + 1);
            setPhase({ kind: 'library' });
          } else {
            setPhase({ kind: 'search', query: lastQuery });
          }
        }}
      />
    );
  }

  // results
  if (!phase.outcome) {
    return (
      <Box flexDirection="column">
        <Text>{t.error(` ${note || 'search failed'}`)}</Text>
        <Text>{t.dim(' press q to quit')}</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      {note && <Text>{t.warning(` ${note}`)}</Text>}
      <ResultList
        outcome={phase.outcome}
        termCols={process.stdout.columns ?? 100}
        termRows={process.stdout.rows ?? 40}
        live={live}
        onRead={(r: RankedResult) => {
          if (live) stopSearch(); // user grabbed a book — stop finding more
          void openBook(r.frames[0]?.url ?? '', r.key, 'results');
        }}
        onExit={() => {
          if (live) stopSearch(); // leaving a live search stops it too
          setPhase({ kind: 'library' });
        }}
      />
    </Box>
  );
}
