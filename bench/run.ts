/**
 * Bench runner — recall/NDCG/MRR over judged queries.
 * `--record NOT passed` → live run against network; output saved to bench/runs/<ts>.json.
 * `--record` present with existing fixture → replay mode (deterministic, offline).
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSearch } from '../src/run-search.js';
import { matchesCriterion } from './metrics.js';

const BENCH_DIR = path.dirname(fileURLToPath(import.meta.url));

interface BenchQuery {
  id: string;
  query: string;
  judged: Array<{ match: string; level: 1 | 2 | 3 }>;
}

export async function runBench(opts: { profile?: string; record?: boolean; live?: boolean }): Promise<void> {
  const queryFiles = (await import('node:fs')).readdirSync(path.join(BENCH_DIR, 'queries')).filter((f) => f.endsWith('.json'));
  const results: unknown[] = [];

  for (const file of queryFiles) {
    const spec = JSON.parse(await readFile(path.join(BENCH_DIR, 'queries', file), 'utf8')) as BenchQuery;
    const fixturePath = path.join(BENCH_DIR, 'fixtures', `${spec.id}.json`);
    let urlOrder: string[] = [];
    let meta: Record<string, unknown> = {};

    if (opts.live) {
      const res = await runSearch(spec.query, { profile: opts.profile });
      urlOrder = res.ranked.filter((r) => r.eligible).map((r) => r.frames[0]?.url ?? '').filter(Boolean);
      meta = { stoppedBy: res.coverage.stoppedBy, durationMs: res.coverage.durationMs, unique: res.uniqueCandidates, verified: res.verifiedCount };
      if (opts.record) {
        await mkdir(path.join(BENCH_DIR, 'fixtures'), { recursive: true });
        await writeFile(fixturePath, JSON.stringify({ urlOrder, meta }, null, 2));
      }
    } else {
      try {
        const fx = JSON.parse(await readFile(fixturePath, 'utf8')) as { urlOrder: string[]; meta?: Record<string, unknown> };
        urlOrder = fx.urlOrder;
        meta = { replay: true, ...(fx.meta ?? {}) };
      } catch {
        console.error(`bench: no fixture for ${spec.id} — run with --record first`);
        continue;
      }
    }

    const judged = new Map<string, number>(spec.judged.map((j) => [j.match, j.level]));
    const ndcg = ndcgManual(urlOrder, judged);
    const recall = recallManual(urlOrder, judged);
    const mrr = mrrManual(urlOrder, judged);
    results.push({ id: spec.id, query: spec.query, ndcg10: ndcg, recall100: recall, mrr, ...meta });
  }

  console.log(JSON.stringify(results, null, 2));
  if (results.length) {
    await mkdir(path.join(BENCH_DIR, 'runs'), { recursive: true });
    await writeFile(path.join(BENCH_DIR, 'runs', `run-${Date.now()}.json`), JSON.stringify(results, null, 2));
  }
}

function ndcgManual(order: string[], judged: Map<string, number>, k = 10): number {
  let dcg = 0;
  for (let i = 0; i < Math.min(k, order.length); i++) {
    const rel = relFor(order[i], judged);
    if (rel > 0) dcg += rel / Math.log2(i + 2);
  }
  const ideal = [...judged.values()].filter((v) => v > 0).sort((a, b) => b - a);
  let idcg = 0;
  for (let i = 0; i < Math.min(k, ideal.length); i++) idcg += ideal[i] / Math.log2(i + 2);
  return idcg > 0 ? dcg / idcg : 0;
}
function recallManual(order: string[], judged: Map<string, number>): number {
  const relevant = [...judged.keys()];
  if (!relevant.length) return 0;
  const got = order.slice(0, 100);
  const hits = relevant.filter((c) => got.some((u) => matchesCriterion(u, c))).length;
  return hits / relevant.length;
}
function mrrManual(order: string[], judged: Map<string, number>): number {
  const gold = [...judged.entries()].filter(([, v]) => v >= 3).map(([c]) => c);
  for (let i = 0; i < order.length; i++) {
    if (gold.some((c) => matchesCriterion(order[i], c))) return 1 / (i + 1);
  }
  return 0;
}
function relFor(url: string, judged: Map<string, number>): number {
  let best = 0;
  for (const [c, level] of judged) if (matchesCriterion(url, c)) best = Math.max(best, level);
  return best;
}
