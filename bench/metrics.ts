/** Ranking quality metrics — pure functions over (order, judged). */

export type Judged = Map<string, number>;   // criterion-key → graded level 0..3

export function ndcgAtK(order: string[], judged: Judged, k = 10): number {
  let dcg = 0;
  for (let i = 0; i < Math.min(k, order.length); i++) {
    const rel = judged.get(order[i]) ?? 0;
    if (rel > 0) dcg += rel / Math.log2(i + 2);
  }
  const ideal = [...judged.values()].filter((v) => v > 0).sort((a, b) => b - a);
  let idcg = 0;
  for (let i = 0; i < Math.min(k, ideal.length); i++) idcg += ideal[i] / Math.log2(i + 2);
  return idcg > 0 ? dcg / idcg : 0;
}

export function recallAtK(order: string[], judged: Judged, minLevel = 1, k = 100): number {
  const relevant = [...judged.entries()].filter(([, v]) => v >= minLevel);
  if (!relevant.length) return 0;
  const got = new Set(order.slice(0, k));
  const hits = relevant.filter(([u]) => [...keysLike(u)].some((c) => got.has(c))).length;
  return hits / relevant.length;
}

export function mrr(order: string[], judged: Judged, minLevel = 3): number {
  const gold = new Set([...judged.entries()].filter(([, v]) => v >= minLevel).map(([u]) => [...keysLike(u)]).flat());
  for (let i = 0; i < order.length; i++) if (gold.has(order[i])) return 1 / (i + 1);
  return 0;
}

/** criterion keys may be canonical URLs or suffix patterns like 'gutenberg.org/ebooks/37' */
function keysLike(criterion: string): string[] {
  if (/^https?:\/\//.test(criterion)) return [canonicalEq(criterion)];
  return [`suffix:${criterion}`];
}

export function canonicalEq(url: string): string {
  return url;
}

/** does a candidate URL satisfy a criterion key (canonical or suffix pattern)? */
export function matchesCriterion(url: string, criterion: string): boolean {
  try {
    const u = new URL(url);
    u.hostname = u.hostname.replace(/^www\./, '');
    if (/^https?:\/\//.test(criterion)) {
      const c = new URL(criterion);
      return u.hostname.replace(/^www\./, '') === c.hostname.replace(/^www\./, '') &&
        u.pathname.replace(/\/+$/, '') === c.pathname.replace(/\/+$/, '');
    }
    return `${u.hostname}${u.pathname}`.includes(criterion.replace(/^https?:\/\//, ''));
  } catch {
    return false;
  }
}
