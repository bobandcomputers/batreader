/**
 * Persian translations from abadis.ir — optional, opt-in via `dict.farsi`.
 *
 * Abadis serves the english→farsi dictionary page fully server-rendered
 * (no API, no captcha): `https://abadis.ir/entofa/<word>/` returns 200 with
 * the 'معنی' row for known words and **410 Gone** for unknown ones. One
 * request per word, cached on disk for a month (misses a week); every
 * failure degrades quietly — a missing translation never breaks the lookup.
 */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { cacheDir } from '../paths.js';
import type { DictConfig } from '../config.js';
import type { FarsiTranslation } from './types.js';
import { persianPlural } from './lemmatize.js';

const URL_BASE = 'https://abadis.ir/entofa/';
const FOUND_TTL_MS = 30 * 24 * 3600_000;
const MISS_TTL_MS = 7 * 24 * 3600_000;

/* ---- parser (pure) ---- */

/** Extract { text, others } from the boxWrd block; null when the page has no meaning row. */
export function parseAbadis(html: string): FarsiTranslation | null {
  const strip = (raw: string): string => raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&zwnj;/g, '\u200c').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  const pick = (label: string): string | undefined => {
    const m = html.match(new RegExp(`<b>${label}</b>\\s*:?\\s*([\\s\\S]*?)(?=<hr|<div|$)`));
    const v = m ? strip(m[1]) : '';
    return v || undefined;
  };
  const text = pick('معنی');
  if (text) return { text, others: pick('معانی دیگر') };
  // Some plurals have a single unlabelled row just above the dictionary's
  // controls. Keep the search out of the examples and community comments.
  const end = html.search(/<div\b[^>]*\bid=["']meanTools["']/i);
  const start = html.lastIndexOf('<hr', end);
  if (start < 0 || end < 0) return null;
  const row = strip(html.slice(start, end));
  return persianPlural(row) ? { text: row } : null;
}

/* ---- cache: keyed by the ENGLISH word (the cache-name sanitizer is ASCII) ---- */

/** Cache file for a word (exposed for tests + tooling). */
export function faCachePath(word: string): string {
  const safe = word.toLowerCase().replace(/[^a-z0-9'-]/g, '_').slice(0, 60);
  return path.join(cacheDir(), 'dict', 'fa', `${safe}.json`);
}

interface FaRecord { t: FarsiTranslation | null; savedAt: number; retrySoon?: boolean }

async function readFaCache(word: string): Promise<FarsiTranslation | null | undefined> {
  try {
    const rec = JSON.parse(await readFile(faCachePath(word), 'utf8')) as FaRecord;
    if (typeof rec.savedAt !== 'number') return undefined;
    const ttl = rec.retrySoon ? 60_000 : rec.t ? FOUND_TTL_MS : MISS_TTL_MS;
    if (Date.now() - rec.savedAt > ttl) return undefined;
    return rec.t;
  } catch {
    return undefined; // not cached
  }
}

/** Read only the local Persian cache so the main dictionary response stays fast. */
export async function readCachedFarsi(word: string): Promise<FarsiTranslation | null | undefined> {
  return readFaCache(word);
}

async function writeFaCache(word: string, t: FarsiTranslation | null, retrySoon = false): Promise<void> {
  try {
    const file = faCachePath(word);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, JSON.stringify({ t, savedAt: Date.now(), retrySoon: retrySoon || undefined } satisfies FaRecord), 'utf8');
    await rename(tmp, file);
  } catch { /* cache is best-effort */ }
}

/* ---- fetch ---- */

export async function fetchFarsi(word: string, cfg: DictConfig, signal?: AbortSignal): Promise<FarsiTranslation | null> {
  const cached = await readFaCache(word);
  if (cached !== undefined) return cached;
  try {
    const { guardedFetch } = await import('../content/fetch.js');
    const res = await guardedFetch(URL_BASE + encodeURIComponent(word.toLowerCase()) + '/', {
      timeoutMs: cfg.timeoutMs,
      maxBytes: 512 * 1024,
      accept: 'text/html',
      signal,
    });
    const t = res.status === 200 ? parseAbadis(new TextDecoder().decode(res.bytes)) : null;
    if (res.status === 200 || res.status === 404 || res.status === 410) await writeFaCache(word, t);
    else await writeFaCache(word, null, true);
    return t;
  } catch {
    if (!signal?.aborted) await writeFaCache(word, null, true);
    return null; // network/guard failure — retryable, so no miss marker
  }
}
