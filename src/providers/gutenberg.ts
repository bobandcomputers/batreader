import { withDomainSlot } from '../verify/ratelimit.js';
import { guardedFetch, GuardError } from '../content/fetch.js';
import type { ProviderAdapter, Formulation, ProviderOutcome } from '../orchestrate/types.js';
import type { SearchResult } from '../rank/types.js';

const GB = 'https://gutendex.com/books';

export const gutenberg: ProviderAdapter = {
  id: 'gutenberg',
  label: 'Project Gutenberg',
  supports: (f) => f.kind !== 'isbn', // gutendex has no isbn field; skip isbn-only formulations
  search: async (f: Formulation, page: number): Promise<ProviderOutcome> => {
    const q1 = f.q.author ? `${f.q.title ?? ''} ${f.q.author}`.trim() : (f.q.title ?? '').trim();
    const params = new URLSearchParams({ search: q1 });
    if (f.q.language) params.set('languages', f.q.language);
    params.set('page', String(Math.max(1, page)));
    const url = `${GB}?${params}`;
    let json: any;
    let notes: string[] = [];
    try {
      const res = await withDomainSlot(url, () => guardedFetch(url, { maxBytes: 512 * 1024, timeoutMs: 10_000 }));
      notes.push(`http_${res.status}`);
      json = JSON.parse(new TextDecoder().decode(res.bytes));
    } catch (e) {
      return { results: [], notes: [errNote(e)], exhaustedPagination: true, requestCount: 1 };
    }
    const results: SearchResult[] = (json.results ?? []).slice(0, 25).map((r: any) => ({
      title: String(r.title ?? '').trim(),
      url: `https://www.gutenberg.org/ebooks/${r.id}`,
      source: 'gutenberg',
      authors: (r.authors ?? []).map((a: any) => a.name).filter(Boolean).slice(0, 2),
      formats: formatsOf(r.formats ?? {}),
      providerId: String(r.id),
      language: (r.languages ?? [])[0],
      providerMeta: { downloads: r.download_count },
    }));
    const nextPage = json.next;
    if (nextPage) {
      const pm = String(nextPage).match(/page=(\d+)/);
      json._nextPage = pm ? Number(pm[1]) : page + 1;
    }
    return { results, notes, exhaustedPagination: !json.next, requestCount: 1 };
  },
};

function formatsOf(formats: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const k of Object.keys(formats)) {
    if (/application\/epub/.test(k)) out.add('epub');
    else if (/pdf/.test(k)) out.add('pdf');
    else out.add('html');
  }
  return [...out];
}

function errNote(e: unknown): string {
  if (e instanceof GuardError) return `guard_${e.code}`;
  return `error:${String(e).slice(0, 40)}`;
}
