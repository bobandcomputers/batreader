/**
 * Search results ledger — windowed keyboard scroll with on-demand growth,
 * semantic filters, explain view, browser-open fallback.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { SearchOutcome, LiveStats } from '../run-search.js';
import { t, sym, statusText, fn } from './theme.js';
import type { RankedResult } from '../rank/types.js';

export interface ResultListProps {
  outcome: SearchOutcome;
  termCols: number;
  termRows: number;
  live?: LiveStats;
  onRead: (r: RankedResult) => void;
  onExit: () => void;
}

type Filter = 'all' | 'fulltext' | 'download' | 'online';

const TRUNC_CACHE = new Map<string, string>();
function trunc(s: string, n: number): string {
  const k = `${n}:${s}`;
  const hit = TRUNC_CACHE.get(k);
  if (hit) return hit;
  const v = s.length > n ? s.slice(0, n - 1) + '…' : s;
  if (TRUNC_CACHE.size > 600) TRUNC_CACHE.clear();
  TRUNC_CACHE.set(k, v);
  return v;
}

export function ResultList({ outcome, termCols, termRows, live, onRead, onExit }: ResultListProps): React.ReactElement {
  const [cursor, setCursor] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [explain, setExplain] = useState(false);
  const [visibleCount, setVisibleCount] = useState(10);
  const selKeyRef = useRef<string | undefined>(undefined);

  const allRows = outcome.ranked.filter((r) => r.eligible);
  const rows = useMemo(() => filterRows(allRows, filter), [allRows, filter]);

  // live reordering: follow the selected book ONLY until the user steers —
  // after the first arrow key the cursor belongs to them (no more fighting)
  const userMovedRef = useRef(false);
  useEffect(() => {
    if (!live || userMovedRef.current) return;
    const key = selKeyRef.current;
    if (!key) return;
    const idx = rows.findIndex((r) => r.key === key);
    if (idx >= 0 && idx !== cursor) setCursor(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  // windowed scroll: clamp cursor, recenter view
  const maxCursor = Math.max(0, rows.length - 1);
  const c = Math.min(cursor, maxCursor);

  useEffect(() => {
    if (rows[c]) selKeyRef.current = rows[c].key;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c, rows]);

  const listH = Math.max(4, termRows - 8);
  const head = Math.max(0, Math.min(c - 2, Math.max(0, rows.length - listH)));
  const latest = rows.slice(head, Math.max(head + 10, Math.min(visibleCount, head + listH))).slice(0, Math.max(listH, 10));
  const shown = latest;
  const sel = rows[c];

  // "infinite scroll": reveal more as the cursor approaches the bottom edge
  useEffect(() => {
    if (c + 3 >= shown.length && visibleCount < rows.length) setVisibleCount((v) => Math.min(rows.length, v + 10));
  });

  useInput((input, key) => {
    if (input === 'q' || key.escape) return onExit();
    if (key.upArrow || input === 'k') { userMovedRef.current = true; setCursor(Math.max(0, c - 1)); }
    if (key.downArrow || input === 'j') { userMovedRef.current = true; setCursor(Math.min(maxCursor, c + 1)); }
    if (key.pageDown || input === ' ') { userMovedRef.current = true; setCursor(Math.min(maxCursor, c + 10)); }
    if (key.pageUp || input === 'b') { userMovedRef.current = true; setCursor(Math.max(0, c - 10)); }
    if (input === 'G') { userMovedRef.current = true; return setCursor(maxCursor); }
    if (input === 'g') { userMovedRef.current = true; return setCursor(0); }
    if (input === 'f') setFilter('fulltext');
    if (input === 'd') setFilter('download');
    if (input === 'o') setFilter('online');
    if (input === 'a') setFilter('all');
    if (input === 'e') setExplain((x) => !x);
    if (input === 'r') { setFilter('all'); setCursor(0); }
    if (key.return && sel) return onRead(sel);
    if (input === 'x' && sel) openBrowser(sel.frames[0]?.url ?? '');
  });

  const cov = outcome.coverage;
  const domain = sel ? (() => { try { return new URL(sel.frames[0].url).hostname.replace(/^www\./, ''); } catch { return '?'; } })() : '';
  return (
    <Box flexDirection="column">
      {live ? (
        <Box flexDirection="row">
          <Text>{fn.field('SEARCH', t.accent(`live · ${live.verified}/${live.total} verified · ⏎ grab a book & stop the search`))}</Text>
        </Box>
      ) : null}
      <Text>{fn.field('RUN', `${cov.stoppedBy} · ${(cov.durationMs / 1000).toFixed(1)}s · queries ${cov.queriesExecuted} · reqs ${cov.requestCount}`)}</Text>
      <Text>{fn.field('PROVIDERS', summarize(cov.providers))}</Text>
      <Text>{fn.field('POOL', `${outcome.uniqueCandidates} unique · ${outcome.verifiedCount} verified · ${outcome.eligibleCount} eligible → showing ${rows.length}${outcome.truncated ? ` (top of full pool)` : ''}`)}</Text>
      <Text>{fn.rule(termCols - 2)}</Text>

      {shown.length === 0 && <Text>{t.secondary(' no results in this filter — a toggles all · q quits')}</Text>}

      {shown.map((r, i) => <LedgerRow key={r.key} r={r} selected={head + i === c} />)}

      <Text>{fn.rule(termCols - 2)}</Text>
      <Text>
        {t.dim(` [${filter}] · f full  d download  o online  a all  e explain  ⏎ read  x browser  q quit`)}
      </Text>

      {explain && sel && <Explain r={sel} cols={termCols} />}
      {sel && !explain && (
        <Text>{t.dimItalic(` ${sym.caret} ${trunc(sel.title, Math.max(24, Math.min(60, termCols - 40)))} · ${domain} · ${sel.availability?.evidence.slice(0, 2).join(' · ') ?? 'unverified'}`)}</Text>
      )}
    </Box>
  );
}

function LedgerRow({ r, selected }: { r: RankedResult; selected: boolean }): React.ReactElement {
  const status = r.availability ? statusText(r.availability.status) : `${t.secondary(sym.unverified)} ${t.secondary('unverified')}`;
  const authors = r.authors.length ? trunc(r.authors[0], 20) : '—';
  const dom = (() => { try { return new URL(r.frames[0].url).hostname.replace(/^www\./, ''); } catch { return '?'; } })();
  const formats = r.availability?.formats.slice(0, 3).join(',') ?? '—';
  const fresh = freshness(r.availability?.checkedAt);
  const score = String(Math.round(r.scores.final * 100)).padStart(3);
  const titleTxt = trunc(r.title, 52);
  return (
    <Text>
      {'   '}
      {t.accent(score)}  {status}  {selected ? t.now(titleTxt) : t.text(titleTxt)}  {t.secondary(authors)}  {t.dim(dom)}  {t.dim(formats)}
      {fresh ? t.dim(` ${fresh}`) : ''}
      {r.reasonCodes.includes('CORROBORATED') ? t.success(' ·2src') : ''}
    </Text>
  );
}

const STALE_AFTER_MS = 7 * 24 * 3600 * 1000; // mirrors default verification cache TTL

/** Compact verification age: 42s · 5m · 3h · 2d · 9d·stale */
export function freshness(checkedAt?: number, now = Date.now()): string {
  if (!checkedAt) return '';
  const ms = Math.max(0, now - checkedAt);
  const s = ms / 1000;
  const [v, u] = s < 60 ? [Math.floor(s), 's'] : s < 3600 ? [Math.floor(s / 60), 'm'] : s < 86400 ? [Math.floor(s / 3600), 'h'] : [Math.floor(s / 86400), 'd'];
  return ms > STALE_AFTER_MS ? `${v}${u}·stale` : `${v}${u}`;
}

export function filterRows(rows: RankedResult[], filter: Filter): RankedResult[] {
  if (filter === 'all') return rows;
  if (filter === 'fulltext') return rows.filter((r) => r.availability?.status === 'FULL_TEXT');
  if (filter === 'download') return rows.filter((r) => r.availability?.status === 'DIRECT_DOWNLOAD');
  return rows.filter((r) => r.availability?.status === 'ONLINE_READER');
}

function summarize(reports: { provider: string; status: string; notes: string[] }[]): string {
  if (!reports?.length) return 'none';
  const ok = reports.filter((r) => r.status === 'ok').length;
  const partial = reports.filter((r) => r.status === 'partial').length;
  const failed = reports.filter((r) => r.status === 'failed').length;
  const notes = reports.flatMap((r) => r.notes).filter((n) => !/^http_\d+$/.test(n)).slice(0, 3);
  return `${reports.length} attempted · ${ok} ok · ${partial} partial · ${failed} failed${notes.length ? ` · ${notes.join(', ')}` : ''}`;
}

function Explain({ r, cols }: { r: RankedResult; cols: number }): React.ReactElement {
  const s = r.scores;
  const dim = (name: string, v: number) => `${name} ${t.accent(v.toFixed(2))}`;
  return (
    <Box marginTop={1} flexDirection="column">
      <Text>{fn.field('SCORES', [dim('rel', s.relevance), dim('ident', s.identity), dim('avail', s.availability), dim('src', s.source), dim('suit', s.suitability)].join(' · '))}</Text>
      <Text>{fn.field('FINAL', `${t.highlight(s.final.toFixed(2))} · eligible ${r.eligible ? t.success('yes') : t.error('no')} · kind ${r.editionKind}`)}</Text>
      <Text>{fn.field('CODES', t.secondary(r.reasonCodes.slice(0, 12).join('  ')))}</Text>
      {r.availability && <Text>{fn.field('VERIFY', t.secondary(`[${r.availability.status}/${r.availability.confidence}] ${r.availability.evidence.slice(0, 3).join(' · ')}`))}</Text>}
      <Text>{fn.rule(Math.max(16, cols - 4))}</Text>
    </Box>
  );
}

async function openBrowser(url: string): Promise<void> {
  try {
    // execFile passes the URL as an argv entry — no shell interpolation of untrusted provider data
    const { execFile } = await import('node:child_process');
    const opener = process.platform === 'darwin' ? 'open'
      : process.platform === 'win32' ? 'cmd'
      : 'xdg-open';
    const args = process.platform === 'win32' ? ['/s', '/c', 'start', '', url] : [url];
    execFile(opener, args, () => undefined);
  } catch {
    /* browser open is best-effort only */
  }
}
