/** DuckDuckGo HTML endpoint adapter (no API key).
 * Unofficial and layout-drift prone: parse defensively, degrade to UNAVAILABLE notes,
 * never crash the run. Platform/query tokens adapt the search to book resources.
 */

import { parse } from 'node-html-parser';
import { withDomainSlot } from '../verify/ratelimit.js';
import { guardedFetch, GuardError } from '../content/fetch.js';
import type { ProviderAdapter, Formulation, ProviderOutcome } from '../orchestrate/types.js';
import type { SearchResult } from '../rank/types.js';

const DDG = 'https://html.duckduckgo.com/html/';

export function ddgQueryString(f: Formulation): string {
  const bits: string[] = [];
  if (f.q.isbn) bits.push(`"${f.q.isbn}"`);
  else if (f.q.title) bits.push(`"${f.q.title}"`);
  if (f.q.author) bits.push(f.q.author);
  switch (f.kind) {
    case 'platform':
      // candidate-resources style amplifiers — no fabricated operators, plain tokens
      bits.push(f.q.platform ?? 'read online');
      break;
    case 'language':
      if (f.q.language) bits.push(langWord(f.q.language));
      break;
    case 'site':
      for (const s of f.q.sites ?? []) bits.push(`site:${s}`);
      break;
    default: break;
  }
  return bits.join(' ');
}

function langWord(l: string): string {
  return ({ de: 'deutsch', ru: 'русская книга', fr: 'livre', es: 'libro', it: 'libro', zh: '全本', ja: '全文 無料' } as Record<string, string>)[l] ?? '';
}

export const duckduckgo: ProviderAdapter = {
  id: 'duckduckgo',
  label: 'DuckDuckGo (open web)',
  supports: (f) => f.kind !== 'author', // open-web author-only queries are noise
  search: async (f, page) => {
    const params = new URLSearchParams({ q: ddgQueryString(f) });
    if (page > 1) {
      // DDG html endpoint paginates via s=<offset> (25/page)
      params.set('s', String((page - 1) * 25));
    }
    const url = `${DDG}?${params}`;
    const notes: string[] = [];
    let html: string;
    try {
      let res = await withDomainSlot(url, () => guardedFetch(url, { maxBytes: 768 * 1024, timeoutMs: 12_000, headers: { accept: 'text/html' } }));
      notes.push(`http_${res.status}`);
      // bot-page fallbacks: the html endpoint also accepts POST (form submit) — retry once
      if (res.status === 403 || res.status === 429 || res.status === 202) {
        res = await withDomainSlot(url, () =>
          guardedFetch(DDG, {
            method: 'GET',
            maxBytes: 768 * 1024,
            timeoutMs: 12_000,
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              referer: DDG,
              accept: 'text/html',
            },
          }),
        );
        notes.push(`post_retry_${res.status}`);
      }
      if (res.status >= 400) {
        notes.push('blocked_by_engine');
        return { results: [], notes, exhaustedPagination: true, requestCount: 2 };
      }
      html = new TextDecoder('utf-8', { fatal: false }).decode(res.bytes);
    } catch (e) {
      notes.push(errNote(e));
      return { results: [], notes, exhaustedPagination: true, requestCount: 2 };
    }

    const root = parse(html);
    const anchors = root.querySelectorAll('a.result__a');
    const snippets = root.querySelectorAll('.result__snippet');
    if (anchors.length === 0) {
      const anomaly = /anomaly|challenge/i.test(html.slice(0, 8000));
      notes.push(anomaly ? 'engine_challenge' : 'layout_drift:0_results');
      return { results: [], notes, exhaustedPagination: true, requestCount: 1 };
    }
    const results: SearchResult[] = [];
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const rawHref = a.getAttribute('href') ?? '';
      const target = unwrddgHref(rawHref);
      if (!isHttp(target)) continue;
      const title = (a.text ?? '').replace(/\s+/g, ' ').trim();
      if (!title) continue;
      const snippet = snippets[i] ? snippets[i].text.replace(/\s+/g, ' ').trim() : undefined;
      results.push({
        title,
        url: target,
        source: 'duckduckgo',
        snippet,
        formats: /\.(epub|pdf|mobi|txt)([?#]|$)/i.test(target) ? [/\.(epub)/i.test(target) ? 'epub' : /\.(pdf)/i.test(target) ? 'pdf' : 'txt'] : ['html'],
      });
    }
    const exhausted = results.length < 20; // heuristic page-end signal for the html endpoint
    notes.push(`anchors ${anchors.length}`);
    return { results, notes, exhaustedPagination: exhausted, requestCount: 1 };
  },
};

/** DDG wraps links as //duckduckgo.com/l/?uddg=<encoded> — unwrap to target. */
export function unwrddgHref(href: string): string {
  if (href.startsWith('//duckduckgo.com/l/') || href.startsWith('https://duckduckgo.com/l/')) {
    try {
      const u = new URL(href.startsWith('//') ? `https:${href}` : href);
      const t = u.searchParams.get('uddg');
      if (t) return t;
    } catch { /* fallthrough */ }
  }
  return href;
}
function isHttp(u: string): boolean {
  return /^https?:\/\//i.test(u);
}
function errNote(e: unknown): string {
  if (e instanceof GuardError) return `guard_${e.code}`;
  return `error:${String(e).slice(0, 40)}`;
}
