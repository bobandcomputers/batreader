/**
 * Vocabulary notebook — persistent, local-only (stateDir/vocabulary.json).
 * Same lemma+meaning+context is one entry; the same word in a genuinely
 * different sentence is a distinct entry. Export is plain portable JSON.
 */

import { createHash } from 'node:crypto';
import path from 'node:path';
import { stateDir } from '../paths.js';
import { readState, updateState } from '../reader/state-file.js';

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
  const data = await readState<VocabEntry[]>(file(), []);
  return Array.isArray(data) ? data : [];
}

export function vocabKey(e: Pick<VocabEntry, 'lemma' | 'definition' | 'sentence'>): string {
  return createHash('sha1').update(`${e.lemma.toLowerCase()}|${e.definition}|${e.sentence}`).digest('hex').slice(0, 16);
}

/** Save; returns false when the identical word+meaning+context already exists. */
export async function saveVocabEntry(input: Omit<VocabEntry, 'id' | 'addedAt'>): Promise<{ saved: boolean; entry: VocabEntry }> {
  const target = file();
  return enqueue(() => updateState<VocabEntry[], { saved: boolean; entry: VocabEntry }>(target, [], all => {
    const id = vocabKey(input);
    const existing = all.find((v) => v.id === id);
    if (existing) return { saved: false, entry: existing };
    const entry: VocabEntry = { ...input, id, addedAt: Date.now() };
    all.unshift(entry);
    return { saved: true, entry };
  }));
}

export async function removeVocabEntry(id: string): Promise<boolean> {
  const target = file();
  return enqueue(() => updateState<VocabEntry[], boolean>(target, [], all => {
    const index = all.findIndex(v => v.id === id);
    if (index < 0) return false;
    all.splice(index, 1);
    return true;
  }));
}

export async function setVocabNote(id: string, note: string): Promise<boolean> {
  const target = file();
  return enqueue(() => updateState<VocabEntry[], boolean>(target, [], all => {
    const entry = all.find((v) => v.id === id);
    if (!entry) return false;
    entry.note = note.trim() || undefined;
    return true;
  }));
}

export async function searchVocabulary(query: string): Promise<VocabEntry[]> {
  const q = query.trim().toLowerCase();
  if (!q) return loadVocabulary();
  const all = await loadVocabulary();
  return all.filter((v) =>
    [v.word, v.lemma, v.definition, v.note ?? '', v.sentence].some((f) => f.toLowerCase().includes(q)),
  );
}
