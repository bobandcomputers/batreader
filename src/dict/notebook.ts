/**
 * Vocabulary notebook — persistent, local-only (stateDir/vocabulary.json).
 * Same lemma+meaning+context is one entry; the same word in a genuinely
 * different sentence is a distinct entry. Export is plain portable JSON.
 */

import { readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { stateDir, ensureDir, sweepStaleTmp } from '../paths.js';

export interface VocabEntry {
  id: string;              // stable: lemma+meaning+context hash
  word: string;            // as it appeared in the book
  lemma: string;
  sensePos?: string;
  definition: string;
  sentence: string;
  bookTitle?: string;
  location?: string;       // e.g. "sec 12/227"
  note?: string;
  review?: 'new' | 'learning' | 'known';
  addedAt: number;
}

let chain: Promise<void> = Promise.resolve();

function file(): string {
  return path.join(stateDir(), 'vocabulary.json');
}

/** Serialize a read-modify-write through the same chain as the writes — no lost updates. */
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export async function loadVocabulary(): Promise<VocabEntry[]> {
  try {
    const data = JSON.parse(await readFile(file(), 'utf8')) as VocabEntry[];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function vocabKey(e: Pick<VocabEntry, 'lemma' | 'definition' | 'sentence'>): string {
  return createHash('sha1').update(`${e.lemma.toLowerCase()}|${e.definition}|${e.sentence}`).digest('hex').slice(0, 16);
}

/** Save; returns false when the identical word+meaning+context already exists. */
export async function saveVocabEntry(input: Omit<VocabEntry, 'id' | 'addedAt'>): Promise<{ saved: boolean; entry: VocabEntry }> {
  return enqueue(async () => {
    const all = await loadVocabulary();
    const id = vocabKey(input);
    const existing = all.find((v) => v.id === id);
    if (existing) return { saved: false, entry: existing };
    const entry: VocabEntry = { ...input, id, addedAt: Date.now() };
    all.unshift(entry);
    await persist(all);
    return { saved: true, entry };
  });
}

export async function removeVocabEntry(id: string): Promise<boolean> {
  return enqueue(async () => {
    const all = await loadVocabulary();
    const next = all.filter((v) => v.id !== id);
    if (next.length === all.length) return false;
    await persist(next);
    return true;
  });
}

export async function setVocabNote(id: string, note: string): Promise<boolean> {
  return enqueue(async () => {
    const all = await loadVocabulary();
    const entry = all.find((v) => v.id === id);
    if (!entry) return false;
    entry.note = note.trim() || undefined;
    await persist(all);
    return true;
  });
}

export async function searchVocabulary(query: string): Promise<VocabEntry[]> {
  const q = query.trim().toLowerCase();
  if (!q) return loadVocabulary();
  const all = await loadVocabulary();
  return all.filter((v) =>
    [v.word, v.lemma, v.definition, v.note ?? '', v.sentence].some((f) => f.toLowerCase().includes(q)),
  );
}

async function persist(entries: VocabEntry[]): Promise<void> {
  await ensureDir(stateDir());
  await sweepStaleTmp(stateDir());
  const tmp = path.join(stateDir(), `.vocab.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmp, JSON.stringify(entries, null, 2), 'utf8');
  await rename(tmp, file());
}

