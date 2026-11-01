import type { BookQuery } from '../normalize.js';
import type { SearchResult } from '../rank/types.js';

export type FormulationKind =
  | 'primary_title' | 'primary_title_author' | 'isbn'
  | 'quoted' | 'platform' | 'site' | 'language' | 'author';

export interface Formulation {
  key: string;
  kind: FormulationKind;
  q: { title?: string; author?: string; isbn?: string; language?: string; sites?: string[]; platform?: string };
  targets: string[];        // provider ids, or ['*']
  rationale: string;
}

export interface ProviderOutcome {
  results: SearchResult[];
  notes: string[];
  exhaustedPagination: boolean;
  requestCount: number;
}

export interface ProviderAdapter {
  id: string;
  label: string;
  supports: (f: Formulation) => boolean;
  search: (f: Formulation, page: number) => Promise<ProviderOutcome>;
}

export interface ProviderReport {
  provider: string;
  status: 'ok' | 'partial' | 'failed' | 'skipped';
  requests: number;
  results: number;
  notes: string[];
  exhaustedPagination: boolean;
}

export interface RoundMetrics {
  round: number;
  queries: number;
  newCandidates: number;
  totalCandidates: number;
}

export interface CoverageSummary {
  providersAttempted: number;
  providersOk: number;
  providersPartial: number;
  providersFailed: number;
  queriesExecuted: number;
  queriesBudget: number;
  requestCount: number;
  rawCandidates: number;
  uniqueCandidates: number;
  verifiedCandidates: number;
  eligibleCandidates: number;
  durationMs: number;
  stoppedBy: string;
  notes: string[];
  reports: ProviderReport[];
}

export function formulationSignature(f: { kind: FormulationKind; q: Formulation['q']; }): string {
  return [f.kind, f.q.title, f.q.author, f.q.isbn, f.q.language, (f.q.sites ?? []).slice().sort().join(','), f.q.platform].map(String).join('|');
}

export function primaryFormulations(query: BookQuery): Formulation[] {
  const out: Formulation[] = [];
  if (query.isbn) {
    out.push({ key: 'isbn', kind: 'isbn', q: { isbn: query.isbn }, targets: ['*'], rationale: 'exact identifier lookup' });
  }
  if (query.title) {
    out.push({ key: 't', kind: 'primary_title', q: { title: query.title }, targets: ['*'], rationale: 'title baseline' });
    if (query.authors?.[0]) {
      out.push({ key: 't+a', kind: 'primary_title_author', q: { title: query.title, author: query.authors[0] }, targets: ['openlibrary', 'googlebooks', 'aria', 'gutenberg'], rationale: 'title + author disambiguation' });
    }
  }
  if (query.authors?.length && !query.title) {
    out.push({ key: 'a', kind: 'author', q: { author: query.authors[0] }, targets: ['openlibrary', 'googlebooks'], rationale: 'author-only broad query' });
  }
  if (query.language) {
    out.push({ key: 'lang', kind: 'language', q: { language: query.language, title: query.title, author: query.authors?.[0] }, targets: ['gutenberg', 'googlebooks'], rationale: 'language-scoped search' });
  }
  return out;
}
