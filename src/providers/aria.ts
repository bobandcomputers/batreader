import { withDomainSlot } from '../verify/ratelimit.js';
import { guardedFetch, GuardError } from '../content/fetch.js';
import type { ProviderAdapter, Formulation, ProviderOutcome } from '../orchestrate/types.js';
import type { SearchResult } from '../rank/types.js';

const IA = 'https://archive.org/advancedsearch.php';

export const aria: ProviderAdapter = {
  id: 'aria',
  label: 'Internet Archive',
  supports: () => true,
  search: async (f, page) => {
    const fl = ['identifier', 'title', 'creator', 'year', 'language'].map((x) => `fl[]=${x}`).join('&');
    const params = new URLSearchParams({ rows: '25', page: String(Math.max(1, page)), output: 'json' });
    const url = `${IA}?q=${encodeURIComponent(qSafe(f))}&${fl}&${params}`;
    let json: any;
    const notes: string[] = [];
    try {
      const res = await withDomainSlot(url, () => guardedFetch(url, { maxBytes: 512 * 1024, timeoutMs: 12_000 }));
      notes.push(`http_${res.status}`);
      if (res.status === 429) {
        return { results: [], notes: [...notes, 'rate_limited_429'], exhaustedPagination: false, requestCount: 1 };
      }
      json = JSON.parse(new TextDecoder().decode(res.bytes));
    } catch (e) {
      return { results: [], notes: [errNote(e)], exhaustedPagination: true, requestCount: 1 };
    }
    const docs = (json?.response?.docs ?? []) as any[];
    const numFound = Number(json?.response?.numFound ?? 0);
    const seen = Math.max(page - 1, 0) * 25 + docs.length;
    const results: SearchResult[] = docs.map((d) => ({
      title: Array.isArray(d.title) ? d.title[0] : String(d.title ?? ''),
      url: `https://archive.org/details/${d.identifier}`,
      source: 'aria',
      authors: [].concat(d.creator ?? []).slice(0, 2).map(String),
      year: Number(d.year) || undefined,
      language: Array.isArray(d.language) ? d.language[0] : d.language,
      formats: ['pdf', 'epub', 'html'],
      providerId: String(d.identifier),
    }));
    return { results, notes, exhaustedPagination: seen >= numFound, requestCount: 1 };
  },
};

function qSafe(f: Formulation): string {
  const bits: string[] = ['mediatype:(texts)'];
  if (f.q.title) bits.push(`(${esc(f.q.title)})`);
  if (f.q.author) bits.push(`(${esc(f.q.author)})`);
  if (f.q.isbn) bits.push(`(isbn:${f.q.isbn})`);
  return bits.join(' AND ');
}
const esc = (s: string): string => s.replace(/["\\]/g, ' ').slice(0, 160);

function errNote(e: unknown): string {
  if (e instanceof GuardError) return `guard_${e.code}`;
  return `error:${String(e).slice(0, 40)}`;
}
