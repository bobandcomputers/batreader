import { withDomainSlot } from '../verify/ratelimit.js';
import { guardedFetch, GuardError } from '../content/fetch.js';
import type { ProviderAdapter, Formulation, ProviderOutcome } from '../orchestrate/types.js';
import type { SearchResult } from '../rank/types.js';

const OL = 'https://openlibrary.org/search.json';
const FIELDS = 'key,title,author_name,first_publish_year,ebook_access,ia,lending_edition,id_isbn,language';

export const openlibrary: ProviderAdapter = {
  id: 'openlibrary',
  label: 'Open Library',
  supports: () => true,
  search: async (f, page) => {
    const params = new URLSearchParams({ fields: FIELDS, page: String(Math.max(1, page)), limit: '25' });
    if (f.q.isbn) params.set('isbn', f.q.isbn);
    else {
      const bits: string[] = [];
      if (f.q.title) bits.push(`title:"${f.q.title}"`);
      if (f.q.author) bits.push(`author:"${f.q.author}"`);
      params.set('q', bits.join(' ') || (f.q.title ?? f.q.author ?? ''));
    }
    const url = `${OL}?${params}`;
    let json: any;
    const notes: string[] = [];
    try {
      const res = await withDomainSlot(url, () => guardedFetch(url, { maxBytes: 512 * 1024, timeoutMs: 10_000 }));
      notes.push(`http_${res.status}`);
      json = JSON.parse(new TextDecoder().decode(res.bytes));
    } catch (e) {
      return { results: [], notes: [errNote(e)], exhaustedPagination: true, requestCount: 1 };
    }

    const pageInt = Number(json.page ?? page);
    const totalHits = Number(json.numFound ?? 0);
    const seen = Math.max(pageInt - 1, 0) * 25 + (json.docs?.length ?? 0);
    const exhausted = seen >= totalHits;

    const results: SearchResult[] = (json.docs ?? []).map((d: any) => {
      const hasEbook = d.ebook_access && d.ebook_access !== 'no_ebook';
      let url: string;
      if (d.ia?.[0]) url = `https://archive.org/details/${d.ia[0]}`;
      else url = `https://openlibrary.org${d.key}`;
      return {
        title: String(d.title ?? '').trim(),
        url,
        source: 'openlibrary',
        authors: (d.author_name ?? []).slice(0, 2),
        isbn: (d.id_isbn ?? []).slice(0, 3).map(String),
        year: d.first_publish_year,
        language: (d.language ?? [])[0],
        formats: hasEbook ? ['html', 'epub'] : undefined,
        providerId: d.key,
        providerMeta: { ebook_access: d.ebook_access },
      };
    });
    return { results, notes, exhaustedPagination: exhausted, requestCount: 1 };
  },
};

function errNote(e: unknown): string {
  if (e instanceof GuardError) return `guard_${e.code}`;
  return `error:${String(e).slice(0, 40)}`;
}
