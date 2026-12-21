/**
 * Persistent dictionary cache — positive entries, negative ("not found")
 * entries, TTL for remote-sourced data. Local seed data is never cached
 * (it's already local). Keys are normalized lemmas.
 */

import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { cacheDir, ensureDir } from '../paths.js';
import type { DictEntry } from './types.js';

interface CacheRecord {
  entry: DictEntry | null;    // null = negative (looked up, nothing found)
  reason?: 'not_found' | 'unreachable'; // why the entry is null
  savedAt: number;
  remote: boolean;            // remote entries expire; negative entries expire slower
}

const NEGATIVE_TTL_MS = 7 * 24 * 3600_000;
const UNREACHABLE_TTL_MS = 60_000; // avoid hammering a failed service, but retry promptly

function fileFor(lemma: string): string {
  const safe = lemma.replace(/[^a-z0-9'-]/gi, '_').slice(0, 60);
  return path.join(cacheDir(), 'dict', `${safe}.json`);
}

export async function readCache(lemma: string, ttlMs: number): Promise<CacheRecord | null> {
  try {
    const rec = JSON.parse(await readFile(fileFor(lemma), 'utf8')) as CacheRecord;
    if (!rec || typeof rec.savedAt !== 'number') return null;
    let ttl: number;
    if (rec.entry === null) ttl = rec.reason === 'unreachable' ? UNREACHABLE_TTL_MS : NEGATIVE_TTL_MS;
    else ttl = rec.remote ? ttlMs : Infinity;
    if (Date.now() - rec.savedAt > ttl) return null;
    return rec;
  } catch {
    return null;
  }
}

export async function writeCache(lemma: string, entry: DictEntry | null, reason?: 'not_found' | 'unreachable'): Promise<void> {
  try {
    const dir = path.join(cacheDir(), 'dict');
    await ensureDir(dir);
    const rec: CacheRecord = {
      entry,
      reason: entry === null ? reason : undefined,
      savedAt: Date.now(),
      remote: Boolean(entry && entry.sources.some(source => source !== 'seed')),
    };
    const tmp = `${fileFor(lemma)}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, JSON.stringify(rec), 'utf8');
    await rename(tmp, fileFor(lemma));
  } catch { /* cache is best-effort */ }
}
