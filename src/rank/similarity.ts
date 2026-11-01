/** String similarity primitives — pure, deterministic. */

export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const maxDist = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aFlags = new Array<boolean>(a.length).fill(false);
  const bFlags = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - maxDist);
    const end = Math.min(b.length, i + maxDist + 1);
    for (let j = start; j < end; j++) {
      if (!bFlags[j] && a[i] === b[j]) { aFlags[i] = bFlags[j] = true; matches++; break; }
    }
  }
  if (matches === 0) return 0;
  let k = 0, transpositions = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aFlags[i]) continue;
    while (!bFlags[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  transpositions /= 2;
  const jaro = (matches / a.length + matches / b.length + (matches - transpositions) / matches) / 3;
  let prefix = 0;
  for (let i = 0; i < Math.min(4, a.length, b.length); i++) {
    if (a[i] === b[i]) prefix++; else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

export function tokens(s: string): string[] {
  return s.split(/\s+/).filter((w) => w.length > 0);
}

/** Dice over token multisets, order-free. */
export function tokenDice(a: string, b: string): number {
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const counts = new Map<string, number>();
  for (const t of tb) counts.set(t, (counts.get(t) ?? 0) + 1);
  let hits = 0;
  for (const t of ta) {
    const c = counts.get(t) ?? 0;
    if (c > 0) { hits++; counts.set(t, c - 1); }
  }
  return (2 * hits) / (ta.length + tb.length);
}

/** Blended title similarity: dice (order-free, absorbs subtitle noise) with a JW floor. */
export function titleSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const d = tokenDice(a, b);
  if (d === 0) return 0; // zero shared tokens → glyph-level JW noise is not book-similarity
  const jw = jaroWinkler(a, b);
  return Math.max(d, jw * 0.95);
}
export function titleSimilarityFull(a: string, b: string): number {
  if (!a || !b) return 0;
  const jw = jaroWinkler(a, b);
  const d = tokenDice(a, b);
  return d > 0 ? Math.max(d, jw * 0.95) : jw * 0.4;
}

/** Author similarity on surname + initials ("Tolkien, J.R.R" ~ "J R R Tolkien"). */
export function authorSimilarity(a: string, b: string): number {
  const na = normAuthor(a), nb = normAuthor(b);
  if (!na.surname || !nb.surname) return 0;
  let score: number;
  if (na.surname === nb.surname) score = 1;
  else score = Math.max(0, jaroWinkler(na.surname, nb.surname) - 0.15);
  if (score >= 0.9 && na.initials.length && nb.initials.length) {
    const ov = na.initials.filter((i) => nb.initials.includes(i)).length;
    if (ov > 0) score = Math.min(1, score + 0.05 * ov);
  }
  return score;
}

export function normAuthor(s: string): { surname: string; initials: string[] } {
  const ts = s.toLowerCase().replace(/[^\p{L}\s.]/gu, ' ').split(/\s+/).filter(Boolean);
  const initials: string[] = [];
  let surname = '';
  for (const t of ts) {
    if (/^[a-z].?$/.test(t) && t.length <= 2) initials.push(t[0]);
    else if (t.length > surname.length) surname = t;
  }
  return { surname, initials };
}
