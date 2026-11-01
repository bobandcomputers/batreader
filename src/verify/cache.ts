/**
 * Verification result cache — canonical-URL keyed, TTL'd, atomic-ish JSON store.
 * Cache hits short-circuit network; stale entries recheck per TTL policy.
 */

import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { hashKey } from '../util/hash.js';
import { cacheDir, ensureDir } from '../paths.js';
import type { AvailabilityRecord, VerifyOptions } from './types.js';
import type { VerifyResult } from './pipeline.js';

function cacheFile(): string {
  return path.join(cacheDir(), 'verify.json');
}

interface CacheEntry {
  record: AvailabilityRecord;
  expiresAt: number;
}

async function loadAll(): Promise<Record<string, CacheEntry>> {
  try {
    return JSON.parse(await readFile(cacheFile(), 'utf8'));
  } catch {
    return {};
  }
}

let saveChain: Promise<void> = Promise.resolve();

export async function verifyCacheGet(url: string, opts: VerifyOptions): Promise<VerifyResult | undefined> {
  const all = await loadAll();
  const e = all[key(url)];
  if (!e) return undefined;
  if (Date.now() > e.expiresAt) return undefined; // stale → recheck
  return { record: e.record, status: 200 };
}

export async function verifyCachePut(url: string, result: VerifyResult, opts: VerifyOptions): Promise<void> {
  const all = await loadAll();
  all[key(url)] = {
    record: result.record,
    expiresAt: Date.now() + opts.cacheTtlMs,
  };
  saveChain = saveChain.then(() => atomicWrite(cacheFile(), JSON.stringify(all))).catch(() => undefined);
}

export async function verifyCachePrune(maxEntries = 5000): Promise<void> {
  const all = await loadAll();
  const entries = Object.entries(all);
  if (entries.length <= maxEntries) return;
  entries.sort((a, b) => a[1].record.checkedAt - b[1].record.checkedAt);
  for (const [k] of entries.slice(0, entries.length - maxEntries)) delete all[k];
  saveChain = saveChain.then(() => atomicWrite(cacheFile(), JSON.stringify(all))).catch(() => undefined);
}

function key(url: string): string {
  return hashKey(url);
}

async function atomicWrite(file: string, data: string): Promise<void> {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, data, 'utf8');
  await rename(tmp, file);
}
