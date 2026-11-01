import { withDomainSlot } from '../verify/ratelimit.js';
import { guardedFetch, GuardError } from '../content/fetch.js';
import type { ProviderAdapter, Formulation, ProviderOutcome } from '../orchestrate/types.js';
import type { SearchResult } from '../rank/types.js';

const GB = 'https://www.googleapis.com/books/v1/volumes';

export const googlebooks: ProviderAdapter = {
  id: 'googlebooks',
  label: 'Google Books',
  supports: () => true,
  search: async (f, page) => {
    const bits: string[] = [];
    if (f.q.isbn) bits.push(`isbn:${f.q.isbn}`);
    if (f.q.title) bits.push(`intitle:${f.q.title}`);
    if (f.q.author) bits.push(`inauthor:${f.q.author}`);
    if (f.q.language) bits.push(`langRestrict:${f.q.language}`);
    const params = new URLSearchParams({ q: bits.join(' '), maxResults: '25', startIndex: String((Math.max(1, page) - 1) * 25) });
    const url = `${GB}?${params}`;
    let json: any;
    const notes: string[] = [];
    try {
      const res = await withDomainSlot(url, () => guardedFetch(url, { maxBytes: 512 * 1024, timeoutMs: 10_000 }));
      notes.push(`http_${res.status}`);
      json = JSON.parse(new TextDecoder().decode(res.bytes));
    } catch (e) {
      return { results: [], notes: [errNote(e)], exhaustedPagination: true, requestCount: 1 };
    }
    if (json.error) notes.push(`api:${json.error?.status ?? 'error'}`);
    const items = (json.items ?? []) as any[];
    const totalItems = Number(json.totalItems ?? 0);
    const seen = (Math.max(1, page) - 1) * 25 + items.length;
    const results: SearchResult[] = items.map((v) => {
      const vol = v.volumeInfo ?? {};
      const eps = v.accessInfo?.epub?.available ? 'epub' : v.accessInfo?.pdf?.available ? 'pdf' : undefined;
      const isbns: string[] = (vol.industryIdentifiers ?? []).map((x: any) => x.identifier).filter(Boolean);
      return {
        title: String(vol.title ?? '') + (vol.subtitle ? `: ${vol.subtitle}` : ''),
        url: vol.canonicalVolumeLink ?? v.selfLink ?? '',
        source: 'googlebooks',
        authors: (vol.authors ?? []).slice(0, 2),
        isbn: isbns.slice(0, 3).map(String),
        year: vol.publishedDate ? Number(String(vol.publishedDate).slice(0, 4)) || undefined : undefined,
        language: vol.language,
        formats: eps ? [eps, 'link'] : ['link'],
        providerId: v.id,
      };
    });
    return { results: results.filter((r) => r.title && r.url), notes, exhaustedPagination: seen >= totalItems, requestCount: 1 };
  },
};

function errNote(e: unknown): string {
  if (e instanceof GuardError) return `guard_${e.code}`;
  return `error:${String(e).slice(0, 40)}`;
}
