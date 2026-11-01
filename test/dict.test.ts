/** Dictionary feature: lemmatizer, word model, layered service (seed+cache, no network), context parsing, notebook. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lemmaCandidates, cleanWordToken, isLookupable } from '../src/dict/lemmatize.js';
import { wordsOfLine, paragraphOf, sentenceForOccurrence, nthOccurrenceBefore } from '../src/dict/words.js';
import { lookup, detectPhrases } from '../src/dict/service.js';
import { buildPrompt, parseAnalysis } from '../src/dict/context.js';
import { loadLibrary } from '../src/reader/library.js';
import { openForReading } from '../src/reader/open.js';
import { loadVocabulary, saveVocabEntry, removeVocabEntry, setVocabNote, searchVocabulary, vocabKey } from '../src/dict/notebook.js';
import type { DictConfig } from '../src/config.js';

let stateDir = '';
let cacheD = '';
const offline: DictConfig = { online: false, timeoutMs: 500, cacheTtlMs: 30 * 24 * 3600_000 };

test.before(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), 'bookfind-dict-state-'));
  cacheD = await mkdtemp(path.join(tmpdir(), 'bookfind-dict-cache-'));
  process.env.BOOKFIND_STATE = stateDir;
  process.env.BOOKFIND_CACHE = cacheD;
});

test.after(async () => {
  delete process.env.BOOKFIND_STATE;
  delete process.env.BOOKFIND_CACHE;
  await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
  await rm(cacheD, { recursive: true, force: true }).catch(() => undefined);
});

test('lemmatize: inflections and irregulars produce ordered candidates, original first', () => {
  const running = lemmaCandidates('Running');
  assert.equal(running[0], 'running');
  assert.ok(running.includes('run'), 'doubling rule must reach the base verb');
  assert.ok(lemmaCandidates('went').includes('go'));
  assert.ok(lemmaCandidates('children').includes('child'));
  assert.ok(lemmaCandidates('happily').includes('happy'));
  assert.ok(lemmaCandidates('stopped').includes('stop'));
  assert.ok(lemmaCandidates('knives').includes('knife'));
  assert.equal(lemmaCandidates('the')[0], 'the');
});

test('cleanWordToken: punctuation stripped, inner apostrophes kept, garbage rejected', () => {
  assert.equal(cleanWordToken('“light,”'), 'light');
  assert.equal(cleanWordToken("don't"), "don't");
  assert.equal(isLookupable('42'), false);
  assert.ok(isLookupable("mother's"));
});

test('word model: spans, paragraph grouping, occurrence-correct sentence', () => {
  const lines = ['The mouse ran past the cat.', 'The mouse hid.'];
  const words = wordsOfLine(lines[0]!);
  assert.equal(words[5]!.text, 'cat.'); // display form keeps punctuation
  const para = paragraphOf(lines, 1);
  assert.equal(para.text, 'The mouse ran past the cat. The mouse hid.');
  // cursor on line 2's "mouse": 1 earlier occurrence → must land in the second sentence
  const nth = nthOccurrenceBefore(para.text, para.wordsBefore + 1, 'mouse');
  assert.equal(nth, 1);
  assert.ok(sentenceForOccurrence(para.text, nth, 'mouse')!.startsWith('The mouse hid.'));
  // cursor on line 1's "cat": no earlier occurrence → the first sentence
  const para1 = paragraphOf(lines, 0);
  assert.ok(sentenceForOccurrence(para1.text, 0, 'cat')!.includes('cat.'));
});

test('service: seed lookup offline, multi-sense preserved, case+punctuation normalized', async () => {
  const r1 = await lookup('LIGHT', offline);
  assert.ok(r1.entry);
  assert.equal(r1.entry!.lemma, 'light');
  assert.ok(r1.entry!.senses.length >= 3, 'light has noun+adjective+verb senses');
  assert.deepEqual(r1.entry!.sources, ['seed']);
  assert.equal(r1.wentOnline, false);
  const r2 = await lookup('“running,”', offline);
  assert.ok(r2.entry);
  assert.equal(r2.entry!.lemma, 'running');
});

test('service: inflected word reaches the lemma entry (gave → give), phrase candidates detected', async () => {
  const r = await lookup('gave', offline, { next: 'up' });
  assert.ok(r.entry);
  assert.equal(r.entry!.lemma, 'give');
  assert.ok(r.phraseCandidates.includes('give up'), 'gave + up should suggest give up');
  assert.ok(detectPhrases('gave', { next: 'up' }).includes('give up'));
  assert.deepEqual(detectPhrases('gave', { next: 'him' }), []);
});

test('service: unknown word offline → clean notFound (no negative written — nothing learned)', async () => {
  const r = await lookup('zzquuxword', offline);
  assert.equal(r.entry, null);
  assert.equal(r.notFound, true);
  assert.equal(r.wentOnline, false);
  const r2 = await lookup('zzquuxword', offline);
  assert.equal(r2.notFound, true);
});

test('negative cache: genuine 404 suppresses online retries; unreachable negatives retry soon', async () => {
  const { writeCache, readCache } = await import('../src/dict/cache.js');
  // genuine 404 → not_found reason → suppresses online for the full TTL
  await writeCache('real404word', null, 'not_found');
  const onlineOn: DictConfig = { online: true, timeoutMs: 500, cacheTtlMs: 30 * 24 * 3600_000 };
  const r = await lookup('real404word', onlineOn);
  assert.equal(r.wentOnline, false, 'a genuine 404 negative must suppress the online retry');
  // unreachable → 10-minute TTL only: backdate past it, online retries
  await writeCache('staleunreach', null, 'unreachable');
  const { readFile, writeFile } = await import('node:fs/promises');
  const f = path.join(process.env.BOOKFIND_CACHE!, 'dict', 'staleunreach.json');
  const rec = JSON.parse(await readFile(f, 'utf8'));
  rec.savedAt = Date.now() - 11 * 60_000;
  await writeFile(f, JSON.stringify(rec));
  assert.equal(await readCache('staleunreach', 30 * 24 * 3600_000), null, 'unreachable negative expired');
  const r2 = await lookup('staleunreach', onlineOn);
  assert.equal(r2.wentOnline, true, 'expired unreachable negative retries online');
});

test('context: prompt carries only word+sentence+senses; parser validates untrusted output', () => {
  const prompt = buildPrompt('light', { headword: 'light', lemma: 'light', senses: [{ pos: 'noun', definition: 'brightness' }], sources: ['seed'], fetchedAt: 0 }, 'She wore a light coat.');
  const obj = JSON.parse(prompt) as Record<string, unknown>;
  assert.ok(!JSON.stringify(obj).includes('bookfind'), 'prompt must not leak unrelated content');
  assert.ok(JSON.stringify(obj).includes('brightness'));

  const good = parseAnalysis('{"senseIndex":0,"explanation":"light = not heavy here","paraphrase":"her coat was not heavy","idiom":"","ambiguous":false}', 'light', 's', 'm1');
  assert.equal(good?.senseIndex, 0);
  assert.equal(good?.aiGenerated, true);
  assert.equal(parseAnalysis('total garbage', 'light', 's', 'm1'), null);
  assert.equal(parseAnalysis('{"senseIndex":0}', 'light', 's', 'm1'), null, 'no explanation → rejected');
});

test('notebook: save, dedup (same meaning+context), distinct contexts, note, search, remove', async () => {
  const base = { word: 'light', lemma: 'light', sensePos: 'adjective', definition: 'not heavy', sentence: 'She wore a light coat.', bookTitle: 'Test', location: 'sec 1/2' };
  const a = await saveVocabEntry(base);
  assert.equal(a.saved, true);
  const b = await saveVocabEntry({ ...base });
  assert.equal(b.saved, false, 'identical entry deduped');
  assert.equal(b.entry.id, a.entry.id);

  const c = await saveVocabEntry({ ...base, sentence: 'The light in the room was soft.', definition: 'brightness' });
  assert.equal(c.saved, true, 'different context → distinct entry');
  assert.notEqual(c.entry.id, a.entry.id);

  await setVocabNote(a.entry.id, 'opposite of heavy');
  const found = await searchVocabulary('heavy');
  assert.equal(found.length, 1);
  assert.equal(found[0]!.note, 'opposite of heavy');

  await removeVocabEntry(a.entry.id);
  assert.ok(!(await searchVocabulary('heavy')).some((v) => v.id === a.entry.id));
  assert.deepEqual(vocabKey(base), a.entry.id);
});

test('dict cache files live under BOOKFIND_CACHE (isolated, cleanable via bookfind cache)', async () => {
  await lookup('light', offline);
  assert.ok(existsSync(path.join(cacheD, 'dict', 'light.json')));
});

test('word cursor: direction-aware movement never sticks on decoration lines', async () => {
  const { moveWordCursor, ordinalOf, cursorAtOrdinal } = await import('../src/ui/word-lookup.js');
  const lines = ['(', '', '*** START of the EBOOK ***', '', 'Mary Shelley wrote this.'];
  // right from '(' crosses the blank + decoration to reach START
  const right = moveWordCursor(lines, { line: 0, word: 0 }, 0, 1);
  assert.equal(lines[right.line]!.includes('START'), true);
  // UP from 'START' must go BACKWARD to '(' area → stays put (no real word above), NOT jump forward
  const up = moveWordCursor(lines, right, -1, 0);
  assert.ok(up.line <= right.line, 'moving up must never move forward');
  // DOWN from the last line: stays at the last real word (document edge)
  const last = moveWordCursor(lines, { line: 4, word: 3 }, 0, 1);
  const down = moveWordCursor(lines, last, 1, 0);
  assert.equal(down.line, last.line);
  // left from 'of' reaches 'START'; right from 'of' reaches 'the'→'EBOOK'
  const back = moveWordCursor(lines, { line: 2, word: 3 }, 0, -1);
  assert.equal(lines[back.line]!.includes('START'), true);
  // ordinal round-trip: same word after a full re-layout simulation
  const ord = ordinalOf(lines, right);
  const reflowed = ['(', '*** START of the EBOOK ***', '', 'Mary', 'Shelley wrote this.'];
  const same = cursorAtOrdinal(reflowed, ord);
  assert.equal(wordsOfLine(reflowed[same.line] ?? '')[same.word]!.text, 'START');
});

test('local import: copy → library → offline open, survives cache wipe via path fallback', async () => {
  const { importLocalBook } = await import('../src/reader/import.js');
  const { rm, mkdtemp: mkd2, writeFile: wf, mkdir: mkd3 } = await import('node:fs/promises');
  const srcDir = await mkd2(path.join(tmpdir(), 'bookfind-src-'));
  const bookPath = path.join(srcDir, 'My Book.txt');
  await wf(bookPath, 'It was a dark and stormy night.\n\nThe captain stared at the sea. '.repeat(10));

  const report = await importLocalBook(bookPath);
  assert.equal(report.failed.length, 0);
  const imp = report.imported[0]!;
  assert.equal(imp.title, 'My Book');

  const lib = await loadLibrary();
  const entry = lib[imp.bookId]!;
  assert.ok(entry, 'import registers the book');
  assert.equal(entry.format, 'txt');
  assert.equal(entry.title, 'My Book');

  // opens entirely offline (path URL is never fetched)
  const out = await openForReading(imp.bookId, entry.url);
  assert.equal(out.doc.format, 'txt');
  assert.ok(out.doc.sections[0]!.blocks.join(' ').includes('dark and stormy'));

  // even with the cached copy gone, the original file still opens (path fallback)
  await rm(path.join(cacheD, 'content', imp.bookId), { recursive: true, force: true });
  const out2 = await openForReading(imp.bookId, entry.url);
  assert.equal(out2.doc.format, 'txt');

  // rejects unsupported + missing files with honest reasons
  const bad = await importLocalBook(path.join(srcDir, 'nope.exe'));
  await wf(path.join(srcDir, 'x.exe'), 'MZ');
  const bad2 = await importLocalBook(path.join(srcDir, 'x.exe'));
  assert.equal(bad.failed[0]!.reason, 'file not found');
  assert.equal(bad2.failed[0]!.reason.includes('unsupported type'), true);

  await rm(srcDir, { recursive: true, force: true });
  await mkd3('/tmp', { recursive: true }); // keep tmpdir import referenced
});

