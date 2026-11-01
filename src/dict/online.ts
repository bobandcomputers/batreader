/**
 * Online dictionary supplement (dictionaryapi.dev — free, keyless). Strictly
 * optional: failures and weird payloads degrade to "no online result" and the
 * response is normalized into the internal model with source attribution.
 */

import { guardedFetch } from '../content/fetch.js';
import type { DictEntry } from './types.js';

export type OnlineResult = { kind: 'found'; entry: DictEntry } | { kind: 'not_found' } | { kind: 'unreachable' };

interface ApiPhonetic { text?: string }
interface ApiMeaning { partOfSpeech?: string; definitions?: Array<{ definition?: string; example?: string; synonyms?: string[] }> }
interface ApiEntry { word?: string; phonetic?: string; phonetics?: ApiPhonetic[]; meanings?: ApiMeaning[] }

export async function fetchOnline(word: string, timeoutMs: number): Promise<OnlineResult> {
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
  let data: ApiEntry[];
  try {
    const res = await guardedFetch(url, { timeoutMs, maxBytes: 512 * 1024, accept: 'application/json' });
    if (res.status === 404) return { kind: 'not_found' };        // genuine: the API knows the word is unknown
    if (res.status >= 400) return { kind: 'unreachable' };       // outage / rate limit
    data = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    return { kind: 'unreachable' };                              // network failure — retry later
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
