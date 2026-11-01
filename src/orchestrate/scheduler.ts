/**
 * Search scheduler — formulation rounds within explicit budgets/stopping rules.
 * Failures are collected, never fatal; partial coverage is reported, not hidden.
 */

import type { AppConfig } from '../config.js';
import type { BookQuery } from '../normalize.js';
import { PROVIDERS } from '../providers/index.js';
import { fuse } from '../rank/stage-c.js';
import { Aggregator, type Candidate } from './aggregator.js';
import { considerExpansion, type ExpansionDecision } from './expansion.js';
import { primaryFormulations, formulationSignature, type Formulation, type ProviderReport } from './types.js';
import { limit } from '../verify/ratelimit.js';

export interface SchedulerRun {
  candidates: Candidate[];
  reports: ProviderReport[];
  coverage: {
    queriesExecuted: number;
    requestCount: number;
    stoppedBy: string;
    durationMs: number;
    notes: string[];
  };
}

interface RoundState {
  queriesExecuted: number;
  requestCount: number;
  pageCursor: Map<string, Map<string, number>>; // sig → providerId → next page
}

export async function runScheduler(query: BookQuery, cfg: AppConfig, opts: { signal?: AbortSignal; onRound?: (candidates: Candidate[]) => void } = {}): Promise<SchedulerRun> {
  const startedAt = Date.now();
  const profile = cfg.search.profiles[cfg.search.profile];
  const deadline = Date.now() + profile.deadlineMs;
  const agg = new Aggregator();
  const reports: ProviderReport[] = [];
  const notes: string[] = [];
  const pageStatus = new Map<string, { exhausted: boolean; page: number }>();
  let queriesExecuted = 0;
  let requestCount = 0;
  let lastNew = 0;
  let round = 0;
  let expansionDepth = 0;
  let stoppedBy = 'unknown';

  const pending: Formulation[] = primaryFormulations(query);
  const doneSigs = new Set<string>();

  await runFormulationRound(pending, 'primary');
  opts.onRound?.(agg.all);
  if (opts.signal?.aborted) stoppedBy = 'aborted';

  // Expansion rounds while budget lives
  while (stoppedBy === 'unknown') {
    if (opts.signal?.aborted) { stoppedBy = 'aborted'; break; }
    if (Date.now() > deadline) { stoppedBy = 'deadline'; break; }
    if (queriesExecuted >= profile.maxQueries) { stoppedBy = 'query_budget'; break; }
    if (requestCount >= profile.maxRequests) { stoppedBy = 'request_budget'; break; }

    if (!profile.expand) { stoppedBy = agg.size >= cfg.search.minPoolEligible ? 'pool_satisfied' : 'expansion_disabled'; break; }

    const eligibleNow = quickEligible(agg.all, query, cfg);
    const roundMetrics = { round, queries: queriesExecuted, newCandidates: lastNew, totalCandidates: agg.size };
    const candidateMap = new Map<string, Candidate>(agg.all.map((c): [string, Candidate] => [c.key, c]));
    const decision: ExpansionDecision = considerExpansion(query, candidateMap, eligibleNow, roundMetrics, expansionDepth, cfg);
    expansionDepth++;
    if (decision.added.length === 0) {
      stoppedBy = decision.triggered.includes('depth_cap') ? 'expansion_depth_cap' : 'no_expansion_value';
      break;
    }
    const freshnessBefore = agg.size;
    const executed = await runFormulationRound(decision.added, `expansion${round + 1}`);
    lastNew = agg.size - freshnessBefore;
    round++;
    opts.onRound?.(agg.all);
    if (executed === 0 && queriesExecuted <= profile.maxQueries) { stoppedBy = 'provider_pool_dry'; break; }
  }
  if (stoppedBy === 'unknown') stoppedBy = 'exhausted';

  return { candidates: agg.all, reports, coverage: { queriesExecuted, requestCount, stoppedBy, durationMs: Date.now() - startedAt, notes } };

  /* ---- one round: dispatch formulations to providers concurrently ---- */

  async function runFormulationRound(fs: Formulation[], label: string): Promise<number> {
    const jobs: Array<() => Promise<void>> = [];
    for (const f of fs) {
      for (const p of PROVIDERS) {
        const targeted = f.targets.includes('*') || f.targets.includes(p.id);
        if (!targeted || !p.supports(f)) continue;
        const sig = `${p.id}:${formulationSignature(f)}`;
        if (doneSigs.has(sig)) continue;
        doneSigs.add(sig);
        if (queriesExecuted >= profile.maxQueries || requestCount + (profile.maxPagesPerProvider) > profile.maxRequests * 3) {
          // budget exhausted — surface the skip instead of silently starving the provider
          if (!reports.some((r) => r.provider === p.id)) {
            reports.push({ provider: p.id, status: 'skipped', requests: 0, results: 0, notes: ['query_budget'], exhaustedPagination: false });
          }
          continue;
        }
        const rep = reports.find((r) => r.provider === p.id && r.status !== undefined) ??
          (() => { const r: ProviderReport = { provider: p.id, status: 'ok', requests: 0, results: 0, notes: [], exhaustedPagination: false }; reports.push(r); return r; })();
        for (let page = 1; page <= profile.maxPagesPerProvider; page++) {
          const ps = pageStatus.get(sig) ?? { exhausted: false, page: 1 };
          if (ps.exhausted && page > ps.page) break;
          queriesExecuted++;
          jobs.push(async () => {
            try {
              const out = await p.search(f, page);
              requestCount += out.requestCount;
              rep.requests += out.requestCount;
              rep.results += out.results.length;
              if (rep.status === 'skipped') rep.status = 'ok'; // ran after a budget skip in an earlier round
              rep.notes = [...new Set([...rep.notes, ...out.notes])].slice(0, 8);
              let newCount = 0;
              for (const frame of out.results) if (agg.add(frame, page)) newCount++;
              pageStatus.set(sig, { exhausted: out.exhaustedPagination, page: page + 1 });
              if (out.results.length && out.exhaustedPagination === false) {
                // refetch deeper page later: append sig back for possible next round
                void sig;
              }
            } catch {
              rep.status = rep.results > 0 ? 'partial' : 'failed';
            }
          });
          if (page >= profile.maxPagesPerProvider) break;
        }
      }
    }
    if (jobs.length === 0) {
      notes.push(`round ${label}: no jobs (budget/provider pool)`);
      return 0;
    }
    // hard deadline: races the concurrent batch, so a slow provider can't blow the budget
    const remaining = Math.max(0, deadline - Date.now());
    const timer = new Promise<'deadline'>((r) => setTimeout(() => r('deadline'), remaining));
    const abortP = opts.signal
      ? new Promise<'aborted'>((r) => opts.signal!.addEventListener('abort', () => r('aborted'), { once: true }))
      : null;
    const raced = await Promise.race([limit(cfg.search.concurrency.providers, jobs.map((j) => (_s: number) => j())), timer, ...(abortP ? [abortP] : [])]);
    if (raced === 'deadline') {
      stoppedBy = 'deadline';
      notes.push(`round ${label}: deadline hit mid-round`);
      return jobs.length;
    }
    if (raced === 'aborted') {
      stoppedBy = 'aborted';
      notes.push(`round ${label}: aborted by user`);
      return jobs.length;
    }
    if (Date.now() > deadline) stoppedBy = 'deadline';
    return jobs.length;
  }

  function quickEligible(cs: Candidate[], q: BookQuery, c: AppConfig) {
    return cs
      .map((cand) => fuse(
        cand.frames,
        { title: q.title, authors: q.authors, isbn: q.isbn, language: q.language },
        undefined,
        c,
      ))
      .filter((r) => r.eligible);
  }
}

