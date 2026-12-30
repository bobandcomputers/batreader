/**
 * Online dictionary supplement — free, keyless English sources queried together:
 *   1. dictionaryapi.dev  (rich: phonetics, examples, synonyms).
 *   2. en.wiktionary.org REST definition endpoint (broad coverage).
 *   3. api.datamuse.com (short WordNet definitions).
 * Strictly optional: failures and weird payloads degrade to "no online result"
 * and the response is normalized into the internal model with attribution.
 */

import { guardedFetch } from '../content/fetch.js';
import { wordLinks } from './lemmatize.js';
import type { DictEntry } from './types.js';

export type OnlineResult = { kind: 'found'; entry: DictEntry } | { kind: 'not_found' } | { kind: 'unreachable' };

interface ApiPhonetic { text?: string; audio?: string }
interface ApiMeaning { partOfSpeech?: string; definitions?: Array<{ definition?: string; example?: string; synonyms?: string[] }> }
interface ApiEntry { word?: string; phonetic?: string; phonetics?: ApiPhonetic[]; meanings?: ApiMeaning[] }

export async function fetchOnline(word: string, timeoutMs: number, signal?: AbortSignal): Promise<OnlineResult> {
  const sources = [fetchDictionaryApi, fetchWiktionary, fetchDatamuse];
  // Ask providers together and prefer one that includes IPA. The definition
  // endpoints differ in response time, so accepting the first result often
  // discards pronunciation data from dictionaryapi.dev.
  if (signal?.aborted) return { kind: 'unreachable' };
  const attempts = sources.map(source => source(word, Math.max(1200, timeoutMs), signal).catch((): OnlineResult => ({ kind: 'unreachable' })));
  return Promise.all(attempts).then(results => {
    const found = results.filter((result): result is Extract<OnlineResult, { kind: 'found' }> => result.kind === 'found');
    const best = found.find(result => result.entry.phonetic?.trim()) ?? found[0];
    if (best) {
      // Some Free Dictionary API links return 404 even for common words.
      // Preserve Wiktionary's recording and form link when another provider
      // wins on definitions, so a link won't vanish during online enrichment.
      const wiki = found.find(result => result.entry.sources.includes('en.wiktionary.org'))?.entry;
      const audioUrl = wiki?.audioUrl ?? found.find(result => result.entry.audioUrl)?.entry.audioUrl;
      if (audioUrl) best.entry.audioUrl = audioUrl;
      if (wiki && wiki !== best.entry && !wordLinks(word, best.entry).length) {
        const base = wordLinks(word, wiki)[0];
        if (base) {
          best.entry.baseWord = base.word;
          best.entry.sources.push(...wiki.sources);
        }
      }
      return best;
    }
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
  let audioUrl: string | undefined;
  for (const e of data) {
    if (!phonetic) phonetic = e.phonetics?.find((p) => p.text)?.text;
    audioUrl ??= e.phonetics?.map(p => recordingUrl(p.audio)).find(Boolean);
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
      audioUrl,
      senses: senses.slice(0, 12),
      sources: ['dictionaryapi.dev'],
      fetchedAt: Date.now(),
    },
  };
}

interface WiktEntry { language?: string; partOfSpeech?: string; definitions?: Array<{ definition?: string; examples?: Array<string | { example?: string }> }> }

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
  // The rendered page supplies both IPA and the recording link in one request.
  const pronunciation = await fetchWiktionaryPronunciation(word, timeoutMs, signal);
  return { kind: 'found', entry: { headword: word, lemma: word, ...parsed, ...pronunciation, fetchedAt: Date.now() } };
}

export async function fetchWiktionaryPronunciation(word: string, timeoutMs: number, signal?: AbortSignal): Promise<Pick<DictEntry, 'phonetic' | 'audioUrl'>> {
  if (signal?.aborted) return {};
  try {
    const res = await guardedFetch(`https://en.wiktionary.org/api/rest_v1/page/html/${encodeURIComponent(word)}`, {
      timeoutMs, maxBytes: 512 * 1024, accept: 'text/html', signal,
    });
    if (res.status >= 400) return {};
    return parseWiktionaryPronunciation(new TextDecoder().decode(res.bytes));
  } catch { return {}; }
}

/** Treat recording links from providers and the on-disk cache as untrusted. */
export function recordingUrl(value?: string): string | undefined {
  if (!value || typeof value !== 'string') return undefined;
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return undefined;
    if (!/\.mp3$/i.test(url.pathname)) return undefined;
    if (url.hostname === 'upload.wikimedia.org' && url.pathname.startsWith('/wikipedia/commons/')) return url.href;
    if (url.hostname === 'api.dictionaryapi.dev' && url.pathname.startsWith('/media/pronunciations/en/')) return url.href;
  } catch { /* malformed link */ }
  return undefined;
}

export function parseWiktionaryPronunciation(html: string): Pick<DictEntry, 'phonetic' | 'audioUrl'> {
  // A page may start with a Translingual section or include other languages.
  const sections = html.split(/(?=<h2\b)/i);
  const english = sections.find(s => /^<h2\b[^>]*\bid=["']English["']/i.test(s))
    ?? (sections.length === 1 && !/^<h2\b/i.test(html) ? html : '');
  const phonetic = parseWiktionaryPhonetic(english);
  for (const audio of english.matchAll(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi)) {
    for (const src of audio[0].matchAll(/\bsrc=["']([^"']+)["']/gi)) {
      const audioUrl = recordingUrl(src[1]);
      if (audioUrl) return { phonetic, audioUrl };
    }
  }
  return { phonetic };
}

/** Extract the first rendered IPA span from a Wiktionary English entry. */
export function parseWiktionaryPhonetic(html: string): string | undefined {
  const spans = html.match(/<span\b[^>]*class="[^"]*\bIPA\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi) ?? [];
  for (const span of spans) {
    const phonetic = stripHtml(span).replace(/\s+/g, ' ').trim();
    if (phonetic && /[\p{L}ˈˌəɪʊæɑɔɛɜʃʒθðŋɡɹɾːˑ]/u.test(phonetic)) return phonetic;
  }
  return undefined;
}

/** Pure: Wiktionary payload → senses. Exported for tests (fixtures, no network). */
export function parseWiktionaryDefinition(data: { en?: WiktEntry[] }): (Pick<DictEntry, 'senses' | 'sources'> & { phonetic?: string }) | null {
  const senses: DictEntry['senses'] = [];
  for (const e of data?.en ?? []) {
    if (e.language && e.language !== 'English') continue; // the en list can begin with Translingual symbols
    for (const d of e.definitions ?? []) {
      const text = d.definition ? stripHtml(d.definition) : '';
      if (!text) continue; // Wiktionary emits empty marker entries
      const examples = (d.examples ?? []).map(example => typeof example === 'string' ? example : example.example ?? '')
        .map(example => stripHtml(example)).filter(Boolean).slice(0, 4);
      senses.push({ pos: e.partOfSpeech?.toLowerCase(), definition: text, examples: examples.length ? examples : undefined });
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
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}
