/**
 * Online dictionary supplement — a chain of free, keyless English sources,
 * tried in order of definition quality:
 *   1. dictionaryapi.dev  (rich: phonetics, examples, synonyms) — currently
 *      behind a Cloudflare bot check that rejects every non-browser client,
 *      so expect the fallbacks to carry the traffic.
 *   2. en.wiktionary.org REST definition endpoint (broad coverage).
 *   3. api.datamuse.com (short WordNet definitions).
 * Strictly optional: failures and weird payloads degrade to "no online result"
 * and the response is normalized into the internal model with attribution.
 */

import { guardedFetch } from '../content/fetch.js';
import type { DictEntry } from './types.js';

export type OnlineResult = { kind: 'found'; entry: DictEntry } | { kind: 'not_found' } | { kind: 'unreachable' };

interface ApiPhonetic { text?: string }
interface ApiMeaning { partOfSpeech?: string; definitions?: Array<{ definition?: string; example?: string; synonyms?: string[] }> }
interface ApiEntry { word?: string; phonetic?: string; phonetics?: ApiPhonetic[]; meanings?: ApiMeaning[] }

export async function fetchOnline(word: string, timeoutMs: number, signal?: AbortSignal): Promise<OnlineResult> {
  const sources: Array<(w: string, t: number, signal: AbortSignal) => Promise<OnlineResult>> = [
    fetchDictionaryApi, fetchWiktionary, fetchDatamuse,
  ];
  // Ask independent providers at the same time. The first usable definition
  // wins, while the aggregate result below still distinguishes "unknown" from
  // "the network was unavailable" when every provider finishes without one.
  const controller = new AbortController();
  const combinedSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
  if (signal?.aborted) return { kind: 'unreachable' };
  const attempts = sources.map(source => source(word, Math.max(1200, timeoutMs), combinedSignal).catch((): OnlineResult => ({ kind: 'unreachable' })));
  let resolveFirst: ((result: OnlineResult) => void) | undefined;
  const firstFound = new Promise<OnlineResult>(resolve => {
    resolveFirst = result => { controller.abort(); resolve(result); };
  });
  for (const attempt of attempts) {
    void attempt.then(result => { if (result.kind === 'found') resolveFirst?.(result); });
  }
  const aggregate = Promise.all(attempts).then(results => {
    let negatives = 0;
    let unreachable = false;
    for (const result of results) {
      if (result.kind === 'unreachable') unreachable = true;
      else negatives++;
    }
    return negatives >= 2 || (negatives === 1 && !unreachable)
      ? { kind: 'not_found' } as const
      : { kind: 'unreachable' } as const;
  });
  return Promise.race([firstFound, aggregate]);
}

/** Source 1 — dictionaryapi.dev. */
async function fetchDictionaryApi(word: string, timeoutMs: number, signal?: AbortSignal): Promise<OnlineResult> {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
  let data: ApiEntry[];
  try {
    const res = await guardedFetch(url, { timeoutMs, maxBytes: 512 * 1024, accept: 'application/json', signal });
    if (res.status === 404) return { kind: 'not_found' };        // genuine: the API knows the word is unknown
    if (res.status >= 400) return { kind: 'unreachable' };       // outage / rate limit / bot wall
    data = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    return { kind: 'unreachable' };                              // network failure — next source, retry later
  }
  if (!Array.isArray(data) || data.length === 0) return { kind: 'not_found' };
  const senses: DictEntry['senses'] = [];
  let phonetic: string | undefined = data[0]!.phonetic;
  for (const e of data) {
    if (!phonetic) phonetic = e.phonetics?.find((p) => p.text)?.text;
    for (const m of e.meanings ?? []) {
      for (const d of m.definitions ?? []) {
        if (!d.definition) continue;
        senses.push({
          pos: m.partOfSpeech,
          definition: d.definition,
          examples: d.example ? [d.example] : undefined,
          synonyms: d.synonyms?.length ? d.synonyms.slice(0, 6) : undefined,
        });
      }
    }
  }
  if (!senses.length) return { kind: 'not_found' };
  return {
    kind: 'found',
    entry: {
      headword: word,
      lemma: word,
      phonetic,
      senses: senses.slice(0, 12),
      sources: ['dictionaryapi.dev'],
      fetchedAt: Date.now(),
    },
  };
}

interface WiktEntry { partOfSpeech?: string; definitions?: Array<{ definition?: string }> }

/** Source 2 — Wiktionary REST definitions (English section only, tags stripped). */
async function fetchWiktionary(word: string, timeoutMs: number, signal?: AbortSignal): Promise<OnlineResult> {
  const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(word)}`;
  let data: { en?: WiktEntry[] };
  try {
    const res = await guardedFetch(url, { timeoutMs, maxBytes: 512 * 1024, accept: 'application/json', signal });
    if (res.status === 404) return { kind: 'not_found' };
    if (res.status >= 400) return { kind: 'unreachable' };
    data = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    return { kind: 'unreachable' };
  }
  const parsed = parseWiktionaryDefinition(data);
  if (!parsed) return { kind: 'not_found' };
  return { kind: 'found', entry: { headword: word, lemma: word, phonetic: undefined, ...parsed, fetchedAt: Date.now() } };
}

/** Pure: Wiktionary payload → senses. Exported for tests (fixtures, no network). */
export function parseWiktionaryDefinition(data: { en?: WiktEntry[] }): Pick<DictEntry, 'senses' | 'sources'> | null {
  const senses: DictEntry['senses'] = [];
  for (const e of data?.en ?? []) {
    for (const d of e.definitions ?? []) {
      const text = d.definition ? stripHtml(d.definition) : '';
      if (!text) continue; // Wiktionary emits empty marker entries
      senses.push({ pos: e.partOfSpeech?.toLowerCase(), definition: text });
      if (senses.length >= 12) break;
    }
    if (senses.length >= 12) break;
  }
  if (!senses.length) return null;
  return { senses, sources: ['en.wiktionary.org'] };
}

/** Source 3 — Datamuse (WordNet definitions, `md=d`). */
async function fetchDatamuse(word: string, timeoutMs: number, signal?: AbortSignal): Promise<OnlineResult> {
  const url = `https://api.datamuse.com/words?sp=${encodeURIComponent(word)}&md=d&max=10`;
  let data: Array<{ word?: string; defs?: string[] }>;
  try {
    const res = await guardedFetch(url, { timeoutMs, maxBytes: 512 * 1024, accept: 'application/json', signal });
    if (res.status === 404) return { kind: 'not_found' };
    if (res.status >= 400) return { kind: 'unreachable' };
    data = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    return { kind: 'unreachable' };
  }
  const parsed = parseDatamuse(data, word);
  if (!parsed) return { kind: 'not_found' };
  return { kind: 'found', entry: { headword: word, lemma: word, phonetic: undefined, ...parsed, fetchedAt: Date.now() } };
}

const DATAMUSE_POS: Record<string, string> = {
  n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', u: '',
};

/** Pure: Datamuse payload → senses (defs are `pos\ttext`, exact spelling preferred). */
export function parseDatamuse(data: Array<{ word?: string; defs?: string[] }>, word: string): Pick<DictEntry, 'senses' | 'sources'> | null {
  const withDefs = (Array.isArray(data) ? data : []).filter((x) => x.defs?.length);
  const item = withDefs.find((x) => x.word?.toLowerCase() === word.toLowerCase()) ?? withDefs[0];
  const senses: DictEntry['senses'] = [];
  for (const def of item?.defs ?? []) {
    const tab = def.indexOf('\t');
    const pos = tab >= 0 ? DATAMUSE_POS[def.slice(0, tab)] ?? '' : '';
    const text = tab >= 0 ? def.slice(tab + 1).trim() : def.trim();
    if (!text) continue;
    senses.push({ pos: pos || undefined, definition: text });
    if (senses.length >= 12) break;
  }
  if (!senses.length) return null;
  return { senses, sources: ['api.datamuse.com'] };
}

/** Wiktionary definitions embed wiki links/italics — strip tags, decode the common entities. */
function stripHtml(s: string): string {
  return s
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}
