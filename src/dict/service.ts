/**
 * Dictionary service — the layered lookup: persistent cache → local seed →
 * optional online supplement. Normalizes punctuation/inflections, keeps every
 * sense, detects phrasal-verb candidates from the surrounding words, and
 * never lets a remote failure break a local lookup.
 */

import type { DictEntry, LookupResult } from './types.js';
import { lemmaCandidates, cleanWordToken } from './lemmatize.js';
import { seedEntry, seedPhrases } from './seed.js';
import { readCache, writeCache } from './cache.js';
import { fetchOnline } from './online.js';
import type { DictConfig } from '../config.js';

export interface LocalLookup {
  result: LookupResult;
  /** The normalized word still worth sending to the online supplement. */
  onlineWord?: string;
}

/** Adjacent words in the same paragraph can form a phrase with the headword. */
export async function lookup(rawWord: string, cfg: DictConfig, neighbors?: { prev?: string; next?: string }): Promise<LookupResult> {
  const local = await lookupLocal(rawWord, cfg, neighbors);
  // Keep the terminal reader instant for bundled and cached definitions. The
  // browser reader explicitly starts its online enrichment request separately.
  if (!cfg.online || local.result.entry || !local.onlineWord) {
    if (!local.result.entry && !local.result.note) local.result.note = cfg.online ? 'no definition found locally' : 'no definition found (online lookup disabled)';
    return local.result;
  }
  const online = await lookupOnline(local.onlineWord, cfg);
  return { ...online, phraseCandidates: local.result.phraseCandidates, wentOnline: true };
}

/** Resolve disk cache and the bundled dictionary without waiting on a network. */
export async function lookupLocal(rawWord: string, cfg: DictConfig, neighbors?: { prev?: string; next?: string }): Promise<LocalLookup> {
  const headword = cleanWordToken(rawWord);
  const result: LookupResult = { entry: null, notFound: false, fromCache: false, wentOnline: false, phraseCandidates: detectPhrases(headword, neighbors) };
  if (!headword || headword.length < 2) { result.note = 'nothing to look up'; return { result }; }

  // 1. persistent cache (a cached entry may have been merged from seed+online)
  let suppressOnline = false; // only a genuine 404 negative suppresses the online retry
  for (const candidate of lemmaCandidates(headword)) {
    const hit = await readCache(candidate, cfg.cacheTtlMs);
    if (hit) {
      result.fromCache = true;
      if (hit.entry) {
        result.entry = retarget(hit.entry, headword, candidate);
        return { result, ...(cfg.online && hit.entry.sources.includes('seed') ? { onlineWord: headword } : {}) };
      }
      result.notFound = true; // negative cache — still try the seed before giving up
      if ((hit.reason ?? 'not_found') !== 'unreachable') suppressOnline = true;
    }
  }

  // 2. local seed (always available, never cached — it IS local)
  for (const candidate of lemmaCandidates(headword)) {
    const seeded = seedEntry(headword, candidate);
    if (seeded) {
      result.notFound = false;
      result.entry = seeded;
      await writeCache(seeded.lemma, seeded); // prime the cache for next time
      return { result, ...(cfg.online ? { onlineWord: headword } : {}) };
    }
  }
  if (result.notFound && suppressOnline) { result.note = 'no definition found (offline result cached)'; return { result }; }
  result.notFound = true;
  return { result, onlineWord: headword };
}

/** Resolve the online supplement after the local result has already rendered. */
export async function lookupOnline(rawWord: string, cfg: DictConfig, signal?: AbortSignal): Promise<LookupResult> {
  const headword = cleanWordToken(rawWord);
  const result: LookupResult = { entry: null, notFound: false, fromCache: false, wentOnline: true, phraseCandidates: [] };
  let lastOnline: 'not_found' | 'unreachable' = 'unreachable';
  for (const candidate of lemmaCandidates(headword).slice(0, 3)) {
    const res = await fetchOnline(candidate, cfg.timeoutMs, signal);
    if (res.kind === 'found') {
      result.entry = retarget(res.entry, headword, candidate);
      await writeCache(result.entry.lemma, result.entry);
      return result;
    }
    if (res.kind === 'not_found') { lastOnline = 'not_found'; break; }
  }
  if (signal?.aborted) return result;
  await writeCache(headword.toLowerCase(), null, lastOnline);
  result.notFound = true;
  result.note = lastOnline === 'not_found'
    ? 'no definition found locally or online'
    : 'No local definition. The online dictionary is unreachable.';
  return result;
}

function retarget(entry: DictEntry, headword: string, lemma: string): DictEntry {
  return { ...entry, headword, lemma };
}

/** Detect seed-listed phrases containing the selected word (e.g. "gave" beside "up" → give up). */
export function detectPhrases(headword: string, neighbors?: { prev?: string; next?: string }): string[] {
  if (!neighbors) return [];
  const norm = (x?: string): string => cleanWordToken(x ?? '').toLowerCase();
  const candidates = lemmaCandidates(norm(headword));
  const phrases = seedPhrases();
  const out: string[] = [];
  const w = norm(headword);
  const p = norm(neighbors.prev);
  const n = norm(neighbors.next);
  for (const phrase of phrases) {
    const parts = phrase.split(' ');
    if (parts.length === 2) {
      for (const head of [w, ...candidates]) {
        if (parts[0] === head && norm(neighbors.next) && parts[1] === n) out.push(phrase);
        if (parts[1] === head && p && parts[0] === p) out.push(phrase);
      }
    } else if (parts.length === 3) {
      for (const head of [w, ...candidates]) {
        if (parts[1] === head && p && n && parts[0] === p && parts[2] === n) out.push(phrase);
      }
    }
  }
  return [...new Set(out)];
}
