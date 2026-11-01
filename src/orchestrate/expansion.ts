/**
 * Adaptive query expansion — evidence-triggered, template-bounded.
 * Triggers can never invent translations or authors; only configured wordmaps.
 */

import type { AppConfig } from '../config.js';
import type { BookQuery } from '../normalize.js';
import { foldTitle } from '../normalize.js';
import type { RankedResult } from '../rank/types.js';
import type { Formulation, RoundMetrics } from './types.js';
import type { Candidate } from './aggregator.js';

const LANG_SITE_HINTS: Record<string, { label: string; domains: string[] }[]> = {
  ru: [{ label: 'ru classics', domains: ['lib.ru', 'az.lib.ru'] }, { label: 'ru modern', domains: ['eksmo.ru', 'bookz.ru'] }],
  de: [{ label: 'de texts', domains: ['de.wikisource.org', 'projekt-gutenberg.org'] }, { label: 'de reader', domains: ['bookrix.com', 'zeno.org'] }],
  fr: [{ label: 'fr texts', domains: ['fr.wikisource.org', 'beq.ebooksgratuits.com'] }, { label: 'fr reader', domains: ['www.ebooksgratuits.com', 'booknode.com'] }],
  es: [{ label: 'es texts', domains: ['es.wikisource.org', 'www.eslomeslo.com'] }, { label: 'es reader', domains: ['biblioteca.org.ar', 'elestudiodelibros.com'] }],
  zh: [{ label: 'zh texts', domains: ['zh.wikisource.org', 'shidianhua.com'] }, { label: 'zh reader', domains: ['xstt5.com', 'www.booksky.org'] }],
  ja: [{ label: 'ja texts', domains: ['ja.wikisource.org', 'www.aozora.gr.jp'] }, { label: 'ja reader', domains: ['www.gutenberg-e.org', 'sai-zen-si.jp'] }],
};

export interface ExpansionDecision {
  added: Formulation[];
  triggered: string[];
  pool: { unique: number; eligible: number; domains: number };
}

/** Decide whether another expansion round is worth a budget slot, and what to query. */
export function considerExpansion(
  query: BookQuery,
  candidates: Map<string, Candidate>,
  eligible: RankedResult[],
  round: RoundMetrics,
  depth: number,
  cfg: AppConfig,
): ExpansionDecision {
  const minNewRatio = cfg.search.expansion.minNewRatio;
  const triggered: string[] = [];
  const added: Formulation[] = [];

  const unique = candidates.size;
  const domains = new Set<string>();
  for (const c of candidates.values()) for (const s of c.provenance) {
    try { domains.add(new URL(s.url).hostname); } catch { /* skip */ }
  }

  if (depth >= cfg.search.expansion.maxDepth) return { added, triggered: ['depth_cap'], pool: { unique, eligible: eligible.length, domains: domains.size } };

  const triggeredPool = unique < cfg.search.minPoolEligible;
  const triggeredIdentity = eligible.length && eligible.filter((e) => e.scores.identity >= 0.85).length / Math.max(1, eligible.length) < 0.4;
  const triggerDomains = domains.size < 4 && unique > 3;
  const triggeredAmbiguous = ambiguousSignal(eligible);
  const triggeredLang = !!query.language && !eligiblesHasLanguage(eligible, query.language);

  // Diminishing discovery: fewer new candidates than minNewRatio of pool, twice in a row
  const triggeredDiminishing = round.newCandidates / Math.max(1, candidates.size) < minNewRatio;

  if (triggeredPool) triggered.push('pool_small');
  if (triggeredIdentity) triggered.push('identity_weak');
  if (triggerDomains) triggered.push('source_diversity_low');
  if (triggeredAmbiguous) triggered.push('ambiguous_title');
  if (triggeredLang) triggered.push('language_missing');

  if (triggeredIdentity && query.title && query.authors?.[0]) {
    added.push({ key: 'q-title', kind: 'quoted', q: { title: `"${query.title}"` }, targets: ['duckduckgo', 'aria'], rationale: 'quoted title amplification' });
    added.push({ key: 'platform', kind: 'platform', q: { title: query.title, author: query.authors[0], platform: 'read online' }, targets: ['duckduckgo'], rationale: 'web-reader discovery' });
  }
  if (triggeredPool && query.title) {
    added.push({ key: 'platform-epub', kind: 'platform', q: { title: query.title, platform: 'epub' }, targets: ['duckduckgo'], rationale: 'direct download discovery' });
    added.push({ key: 'platform-guten', kind: 'platform', q: { title: query.title, platform: 'gutenberg' }, targets: ['duckduckgo'], rationale: 'public archive discovery' });
  }
  if (triggeredLang && query.language) {
    for (const hint of LANG_SITE_HINTS[query.language] ?? []) {
      added.push({ key: `site-${hint.label}`, kind: 'site', q: { title: query.title, author: query.authors?.[0], language: query.language, sites: hint.domains }, targets: ['duckduckgo'], rationale: `${hint.label} targeted` });
    }
    added.push({ key: 'lang-wide', kind: 'language', q: { language: query.language, title: query.title, author: query.authors?.[0] }, targets: ['gutenberg', 'googlebooks'], rationale: 'language widen' });
  }
  if (triggerDomains && query.title) {
    // site targeting over the user's configured domains (live ones carry trust)
    const userDomains = cfg.domains.map((d) => d.pattern.replace(/^https?:\/\//, '').replace(/\/+$/, '')).filter((s) => /\./.test(s));
    if (userDomains.length) {
      added.push({ key: 'site-user', kind: 'site', q: { title: query.title, sites: userDomains }, targets: ['duckduckgo'], rationale: 'your configured domains' });
    }
  }

  // filter out kinds that contributed nothing last round (diminishing guard)
  const filtered = triggeredDiminishing && round.newCandidates > 0
    ? added.filter((f) => f.kind !== 'primary_title' && f.kind !== 'isbn')
    : added;
  return { added: filtered, triggered, pool: { unique, eligible: eligible.length, domains: domains.size } };
}

function ambiguousSignal(eligible: RankedResult[]): boolean {
  // several distinct identity buckets title-present but identity<0.85
  const strong = eligible.filter((e) => e.scores.identity >= 0.85).length;
  return eligible.length >= 5 && strong === 0;
}

function eligiblesHasLanguage(eligible: RankedResult[], lang: string): boolean {
  return eligible.some((e) => e.availability?.evidence.some((ev) => ev.toLowerCase().includes(lang)) || langToken(e.title, lang));
}
function langToken(title: string, lang: string): boolean {
  const L = ({ ru: 'русская', de: 'deutsch', fr: 'french', es: 'spanish', zh: '全本', ja: '全文' } as Record<string, string>)[lang];
  return L ? foldTitle(title).includes(L.toLowerCase()) : false;
}
