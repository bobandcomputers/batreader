/**
 * Top-level search runner — LIVE by default: the pool appears as providers
 * report, each verification re-fuses and re-sorts the visible list, and an
 * AbortSignal stops all further work the moment the user grabs a book.
 * Emits progress events for the UI meter.
 */

import { loadConfig, type AppConfig } from './config.js';
import { parseQuery, type BookQuery } from './normalize.js';
import { runScheduler } from './orchestrate/scheduler.js';
import { stageA } from './rank/stage-a.js';
import { fuse } from './rank/stage-c.js';
import { llmRerank } from './rank/llm.js';
import type { RankedResult } from './rank/types.js';
import { verifyResult } from './verify/pipeline.js';
import type { Candidate } from './orchestrate/aggregator.js';

export interface ProgressEvent {
  phase: 'search' | 'verify' | 'llm' | 'done';
  label?: string;
  done?: number;
  total?: number;
}

export interface LiveStats { verified: number; total: number }

export interface SearchOutcome {
  query: BookQuery;
  ranked: RankedResult[];
  truncated: boolean;
  coverage: Awaited<ReturnType<typeof runScheduler>>['coverage'] & {
    providers: Awaited<ReturnType<typeof runScheduler>>['reports'];
    durationMs: number;
    rawCandidates: number;
  };
  uniqueCandidates: number;
  verifiedCount: number;
  eligibleCount: number;
}

export interface LiveHandlers {
  onProgress?: (e: ProgressEvent) => void;
  /** first ranked pool ready — rows visible immediately, unverified */
  onPool?: (ranked: RankedResult[], stats: LiveStats) => void;
  /** after each verification: re-fused, re-sorted list */
  onUpdate?: (ranked: RankedResult[], stats: LiveStats) => void;
  onDone?: (outcome: SearchOutcome, aborted: boolean) => void;
}

const MAX = 100;

export async function runSearchLive(rawQuery: string, opts: { profile?: string; signal?: AbortSignal } & LiveHandlers = {}): Promise<SearchOutcome> {
  const started = Date.now();
  const cfg: AppConfig = await loadConfig();
  if (opts.profile && cfg.search.profiles[opts.profile as 'fast' | 'balanced' | 'exhaustive']) {
    cfg.search.profile = opts.profile as AppConfig['search']['profile'];
  }
  if (process.env.BOOKFIND_LLM === '1' || process.env.BOOKFIND_LLM === 'true') cfg.llm.enabled = true;
  const query = parseQuery(rawQuery);
  const progress = opts.onProgress ?? (() => undefined);
  const signal = opts.signal;
  const q2 = { title: query.title, authors: query.authors, isbn: query.isbn, language: query.language };
  let poolEmitted = false;

  progress({ phase: 'search', label: 'planning' });
  const run = await runScheduler(query, cfg, {
    signal,
    onRound: (candidates: Candidate[]) => {
      if (!opts.onPool || poolEmitted || signal?.aborted) return;
      const ranked = fuseAll(candidates, q2, cfg);
      if (ranked.some((r) => r.eligible)) {
        poolEmitted = true;
        opts.onPool(ranked, { verified: 0, total: ranked.filter((r) => r.eligible).length });
      }
    },
  });

  // Stage B pre-screen: fuse without availability to find the verification-worthy pool
  const preRanked = fuseAll(run.candidates, q2, cfg);
  const eligiblePool = preRanked
    .filter((r) => r.eligible && stageA({ title: r.title }).keep)
    .sort((a, b) => b.scores.final - a.scores.final)
    .slice(0, Math.min(cfg.search.profiles[cfg.search.profile].maxVerify, MAX));
  if (!poolEmitted && !signal?.aborted) {
    poolEmitted = true;
    opts.onPool?.(preRanked.slice(0, MAX), { verified: 0, total: eligiblePool.length });
  }

  // Progressive verification: worker pool, abortable, re-fusing the visible
  // list after every result so reordering happens live. Failures are
  // non-fatal — one bad URL never terminates the search.
  const rankedByKey = new Map<string, RankedResult>(run.candidates.map((c) => [c.key, fuse(c.frames, q2, undefined, cfg)] as const));
  const availability = new Map<string, Awaited<ReturnType<typeof verifyResult>>>();
  const verifyOpts = { probeCapBytes: cfg.verify.probeCapBytes, downloadCapBytes: cfg.verify.downloadCapBytes, timeoutMs: cfg.verify.timeoutMs, cacheTtlMs: cfg.verify.cacheTtlMs };
  let verified = 0;

  const emit = (): void => {
    if (!opts.onUpdate && !opts.onPool) return;
    const ranked = sortedTop(rankedByKey);
    opts.onUpdate?.(ranked, { verified, total: eligiblePool.length });
  };

  const queue = [...eligiblePool];
  const worker = async (): Promise<void> => {
    while (queue.length > 0 && !signal?.aborted) {
      const r = queue.shift()!;
      const frame = r.frames.find((f) => f.url === r.availability?.canonicalUrl) ?? r.frames[0];
      try {
        const res = await verifyResult({ ...frame, url: r.frames[0].url }, verifyOpts);
        availability.set(r.key, res);
        rankedByKey.set(r.key, fuse(r.frames, q2, res.record, cfg));
      } catch {
        // leave the row UNVERIFIED — fuse already ranks uncertainty honestly
      }
      verified++;
      progress({ phase: 'verify', done: verified, total: eligiblePool.length });
      emit();
    }
  };
  await Promise.all(Array.from({ length: Math.min(cfg.verify.concurrency, Math.max(1, queue.length)) }, worker));

  // Stage D — optional LLM re-rank of a bounded shortlist (skipped when aborted)
  if (cfg.llm.enabled && !signal?.aborted) {
    progress({ phase: 'llm' });
    const res = await llmRerank(sortedTop(rankedByKey), { title: query.title, authors: query.authors }, cfg);
    for (const r of res.adjusted) rankedByKey.set(r.key, r);
  }

  progress({ phase: 'done' });
  const aborted = signal?.aborted === true;
  const outcome: SearchOutcome = {
    query,
    ranked: sortedTop(rankedByKey),
    truncated: run.candidates.length > MAX,
    coverage: {
      ...run.coverage,
      durationMs: Date.now() - started,
      rawCandidates: preRanked.length,
      providers: run.reports,
    },
    uniqueCandidates: run.candidates.length,
    verifiedCount: availability.size,
    eligibleCount: preRanked.filter((r) => r.eligible).length,
  };
  opts.onDone?.(outcome, aborted);
  return outcome;
}

function fuseAll(candidates: Candidate[], q: { title?: string; authors?: string[]; isbn?: string; language?: string }, cfg: AppConfig): RankedResult[] {
  return candidates
    .map((c) => fuse(c.frames, q, undefined, cfg))
    .sort(byRank)
    .slice(0, MAX);
}

/** Total order: score desc, then key — equal scores must never swap between updates. */
function byRank(a: RankedResult, b: RankedResult): number {
  return b.scores.final - a.scores.final || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

function sortedTop(rankedByKey: Map<string, RankedResult>): RankedResult[] {
  return [...rankedByKey.values()].sort(byRank).slice(0, MAX);
}

/** Complete, non-interactive run: everything, then the final outcome. */
export async function runSearch(rawQuery: string, opts: { profile?: string; onProgress?: (e: ProgressEvent) => void } = {}): Promise<SearchOutcome> {
  return runSearchLive(rawQuery, { ...opts, onUpdate: undefined, onPool: undefined });
}
