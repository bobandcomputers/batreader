/**
 * Candidate aggregation — providers yield records, candidates are merged resources.
 * Repeated copies count as corroboration, never as separate evidence.
 */

import type { SearchResult } from '../rank/types.js';
import { canonicalUrl, dedupeKey } from '../rank/stage-c.js';

export interface Candidate {
  key: string;
  title: string;
  frames: SearchResult[];
  provenance: Array<{ provider: string; url: string; page: number; snippet?: string; retrievedAt: number }>;
  corroborations: number;
}

export class Aggregator {
  private byKey = new Map<string, Candidate>();

  add(frame: SearchResult, page: number): boolean {
    if (!frame.title?.trim() || !frame.url || !isHttp(frame.url)) return false;
    const k = dedupeKey({ ...frame, url: canonicalUrl(frame.url) });
    const existing = this.byKey.get(k);
    if (existing) {
      // corroboration: same resource seen again — provenance grows, evidence does not multiply
      if (!existing.frames.some((f) => f.source === frame.source && normTitleOf(f) === normTitleOf(frame))) {
        existing.frames.push(frame);
      }
      existing.provenance.push({ provider: frame.source, url: frame.url, page, snippet: frame.snippet, retrievedAt: Date.now() });
      existing.corroborations++;
      return false; // not a new candidate
    }
    this.byKey.set(k, {
      key: k,
      title: frame.title,
      frames: [frame],
      provenance: [{ provider: frame.source, url: frame.url, page, snippet: frame.snippet, retrievedAt: Date.now() }],
      corroborations: 1,
    });
    return true;
  }

  get size(): number { return this.byKey.size; }
  get all(): Candidate[] { return [...this.byKey.values()]; }
}

function normTitleOf(f: SearchResult): string {
  return f.title.toLowerCase().replace(/\s+/g, ' ').trim();
}
function isHttp(u: string): boolean {
  return /^https?:\/\//i.test(u);
}
