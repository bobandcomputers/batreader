import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DictConfig } from '../config.js';
import { guardedFetch } from '../content/fetch.js';
import { cacheDir, ensureDir } from '../paths.js';
import { hashKey } from '../util/hash.js';
import { readCache } from './cache.js';
import { cleanWordToken } from './lemmatize.js';
import { fetchWiktionaryPronunciation, recordingUrl } from './online.js';

const MAX_BYTES = 1024 * 1024;

function isMp3(bytes: Uint8Array): boolean {
  return bytes.length > 10 && bytes.length <= MAX_BYTES && (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || // ID3
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)); // MPEG frame
}

async function download(url: string, timeoutMs: number, signal?: AbortSignal): Promise<Uint8Array | undefined> {
  signal?.throwIfAborted();
  const res = await guardedFetch(url, {
    timeoutMs, maxBytes: MAX_BYTES, maxRedirects: 0, attempts: 1, accept: 'audio/mpeg', signal,
  }).catch(() => null);
  signal?.throwIfAborted();
  if (res?.status === 429 || res?.status === 503) throw new Error('Pronunciation service busy. Try again later.');
  if (res?.status === 200 && !res.truncated && /^audio\/(mpeg|mp3)\b/i.test(res.contentType ?? '') && isMp3(res.bytes)) return res.bytes;
  return undefined;
}

/** Use the spelling on screen. A cached definition for 'man' must never
 * make Listen pronounce 'men' as 'man'. Older dictionary entries lack audio. */
export async function loadPronunciation(rawWord: string, cfg: DictConfig, signal?: AbortSignal): Promise<{ file: string; bytes: Uint8Array }> {
  signal?.throwIfAborted();
  if (cfg.audio === false) throw new Error('Enable Listen in batreader config.');
  const word = cleanWordToken(rawWord).toLowerCase();
  if (word.length > 100 || !/^\p{L}[\p{L}'’ -]*$/u.test(word)) throw new Error('Select a word to hear it.');
  const file = path.resolve(cacheDir(), 'dict', 'audio', `${hashKey(word)}.mp3`);
  const cached = await readFile(file).catch(() => null);
  if (cached && isMp3(cached)) return { file, bytes: cached };
  if (!cfg.online) throw new Error('No cached recording. Online English lookup is off.');

  const hit = await readCache(word, cfg.cacheTtlMs);
  const known = hit?.entry?.lemma === word ? recordingUrl(hit.entry.audioUrl) : undefined;
  let bytes = known ? await download(known, cfg.timeoutMs, signal) : undefined;
  if (!bytes) {
    const { audioUrl } = await fetchWiktionaryPronunciation(word, cfg.timeoutMs, signal);
    signal?.throwIfAborted();
    if (audioUrl && audioUrl !== known) bytes = await download(audioUrl, cfg.timeoutMs, signal);
  }
  if (!bytes) throw new Error('No recording available for this word.');
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, bytes, { mode: 0o600 });
    await rename(tmp, file);
  } finally { await rm(tmp, { force: true }); }
  return { file, bytes };
}
