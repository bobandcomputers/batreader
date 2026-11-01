import { domainTrust, type AppConfig } from '../config.js';
import { foldTitle, romanFold, splitSubtitle } from '../normalize.js';
import { ReasonCodeT } from './codes.js';
import { stageA } from './stage-a.js';
import { stageB } from './stage-b.js';
import type { RankedResult, SearchResult, Scores } from './types.js';
import { AVAIL_DIM, CONF_DIM, type AvailabilityRecord, type AvailabilityStatus } from '../verify/types.js';
import { tokens, authorSimilarity } from './similarity.js';

const normTitle = (s: string) => romanFold(foldTitle(splitSubtitle(s).title));

export function dedupeKey(frame: SearchResult): string {
  return `url:${canonicalUrl(frame.url)}`;
}

export function canonicalUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    for (const p of [...x.searchParams.keys()]) if (/^(utm_|ref|referral|gclid|fbclid)/i.test(p)) x.searchParams.delete(p);
    x.search = x.search.replace(/^\?$/, '');
    x.pathname = x.pathname.replace(/\/+$/, '') || '/';
    x.hostname = x.hostname.replace(/^www\./, '').toLowerCase();
    x.protocol = 'https:';
    return x.toString();
  } catch {
    return u;
  }
}

export function fuse(
  frames: SearchResult[],                      // merged records for ONE candidate
  q: { title?: string; authors?: string[]; isbn?: string; language?: string },
  availability: AvailabilityRecord | undefined,
  cfg: AppConfig,
): RankedResult {
  const bestTitle = best(frames.map((f) => f.title));
  const allAuthors = [...new Set(frames.flatMap((f) => f.authors ?? []))].slice(0, 3);
  const codes: ReasonCodeT[] = [];

  // Stage A flags (cheapest screen)
  const sa = stageA({ title: bestTitle, snippet: frames[0]?.snippet });
  codes.push(...sa.flags);

  // Stage B relevance/identity — max across merged records (provider metadata noise shouldn't bury a book)
  const qObj = { title: q.title, authors: q.authors, isbn: q.isbn, language: q.language };
  let relevance = 0, identity = 0;
  for (const f of frames) {
    const sb = stageB(f, qObj);
    relevance = Math.max(relevance, sb.relevance);
    identity = Math.max(identity, sb.identity);
  }
  const sbBest = stageB(bestFrame(frames, qObj), qObj);
  codes.push(...sbBest.codes.filter((c) => !c.startsWith('GATE')));

  // weak-identity products: summary/adaptation books are not the book — damp identity.
  // Merged-frame uncertainty: if only SOME records say "study guide", keep partial credit.
  const anySummary = frames.some((f) => /\b(study guide|sparknotes|cliffs?notes|book summary|\bsumm?ary\b)/i.test(f.title));
  const allSummary = frames.every((f) => /\b(study guide|sparknotes|cliffs?notes|book summary|\bsumm?ary\b)/i.test(f.title));
  if (sa.editionKind === 'summary' || sa.editionKind === 'adaptation' || anySummary) {
    identity = Math.min(identity, allSummary ? 0.25 : 0.5);
  }
  // wrong-author damp: judge the frame that best matches the title, not the union of authors
  const bf = bestFrame(frames, qObj);
  if (q.authors?.length && (bf.authors?.length ?? 0) > 0) {
    const bfAuth = Math.max(...(bf.authors ?? ['']).map((a) => authorSimilarity(q.authors![0], a)));
    if (bfAuth < 0.4) {
      identity = Math.min(identity, 0.45);
      codes.push('AUTHOR_CONTRADICTION');
    }
  }

  // Availability dim — verified facts only; UNVERIFIED is damped, never credited
  let avail = 0.35; // unverified default, damped
  if (availability) {
    avail = AVAIL_DIM[availability.status] * CONF_DIM[availability.confidence];
    const sc = statusCodes(availability.status);
    if (sc) codes.push(...sc);
    if (availability.evidence.some((e) => e.includes('scanned'))) codes.push('AVAIL_SCANNED');
  }
  if (q.isbn && frames.some((f) => f.isbn?.includes(q.isbn!))) codes.push('ISBN_EXACT');

  // Source dim — trust can climb, never resurrect
  const trust = domainTrust(frames[0]?.url ?? '', cfg);
  const isoBookish = isBookishUrl(frames[0]?.url ?? '');
  const source = clamp01(trust.trust * (isoBookish ? 1 : 0.85));
  codes.push(trust.from === 'config' ? 'TRUST_config' : trust.from === 'known' ? 'TRUST_HIGH' : 'TRUST_web');
  if (frames.length > 1) codes.push('CORROBORATED');

  // Suitability dim — format + language preference
  const fmts = [...new Set([...frames.flatMap((f) => f.formats ?? []), ...(availability?.formats ?? [])])];
  const lang = availability && q.language
    ? matchLang(bestTitle, availability.formats.join(','), q.language)
    : undefined;
  const suitability = clamp01(formatScore(fmts, cfg) * (q.language ? (lang ? 1 : 0.45) : 1));

  // Fusion
  const w = cfg.rank.weights;
  let final = w.relevance * relevance + w.identity * identity + w.availability * avail + w.source * source + w.suitability * suitability;

  // Gates — mismatch/death cannot be outweighed by trust or format
  if (identity < cfg.rank.gates.identityFloor) { final = Math.min(final, cfg.rank.gates.cap); codes.push('GATE_identity'); }
  if (relevance < cfg.rank.gates.relevanceFloor) { final = Math.min(final, cfg.rank.gates.cap); codes.push('GATE_relevance'); }
  if (availability?.status === 'UNAVAILABLE') { final = Math.min(final, cfg.rank.gates.unavailableCap); codes.push('GATE_dead'); }

  return {
    key: dedupeKey(frames[0]),
    frames,
    title: bestTitle,
    authors: allAuthors,
    editionKind: sa.editionKind,
    availability,
    scores: { relevance, identity, availability: avail, source, suitability, final },
    reasonCodes: [...new Set(codes)],
    eligible: relevance >= cfg.rank.gates.relevanceFloor && identity >= cfg.rank.gates.identityFloor && sa.keep,
  };
}

function bestFrame(frames: SearchResult[], q: { title?: string; authors?: string[] }): SearchResult {
  let best = frames[0];
  let bestScore = -1;
  for (const f of frames) {
    const t = normTitle(f.title) || '';
    let s = t === normTitle(q.title ?? '') ? 1 : 0;
    if (f.authors?.length && q.authors?.length) s += 0.01;
    if (s > bestScore) { bestScore = s; best = f; }
  }
  return best;
}

function statusCodes(status: AvailabilityStatus): ReasonCodeT[] {
  switch (status) {
    case 'FULL_TEXT': return ['AVAIL_FULL_TEXT'];
    case 'DIRECT_DOWNLOAD': return ['AVAIL_DOWNLOAD'];
    case 'ONLINE_READER': return ['AVAIL_ONLINE'];
    case 'PARTIAL_PREVIEW': return ['AVAIL_PREVIEW'];
    case 'RESTRICTED': return ['AVAIL_RESTRICTED'];
    case 'UNAVAILABLE': return ['AVAIL_DEAD'];
    default: return ['AVAIL_UNVERIFIED'];
  }
}

const FORMAT_PREF: Record<string, number> = { epub: 1, txt: 0.9, html: 0.85, pdf: 0.8, mobi: 0.6, link: 0.4 };
function formatScore(fmts: string[], cfg: AppConfig): number {
  let best = 0.3;
  for (const f of fmts) {
    let score = FORMAT_PREF[f.toLowerCase()] ?? 0.4;
    if (cfg.preferredFormats?.length && cfg.preferredFormats.includes(f.toLowerCase())) score = Math.min(1, score + 0.1);
    if (score > best) best = score;
  }
  return best;
}

function matchLang(title: string, fmtsJoined: string, lang: string): boolean {
  try {
    if (fmtsJoined.toLowerCase().includes(lang)) return true;
    return false;
  } catch { return false; }
}

function isBookishUrl(url: string): boolean {
  const u = url.toLowerCase();
  return /gutenberg|archive\.org|wikisource|openlibrary|books\.google|manybooks|standard-ebooks|annas-?\s*archive/i.test(u);
}

function best(list: string[]): string {
  return list.reduce((a, b) => (b.length > a.length ? b : a), '');
}
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export const _tokens = tokens;
