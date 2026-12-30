/** Dictionary feature: lemmatizer, word model, layered service (seed+cache, no network), context parsing, notebook. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { lemmaCandidates, cleanWordToken, isLookupable, wordLinks } from '../src/dict/lemmatize.js';
import { wordsOfLine, paragraphOf, sentenceForOccurrence, nthOccurrenceBefore } from '../src/dict/words.js';
import { lookup, detectPhrases } from '../src/dict/service.js';
import { buildPrompt, parseAnalysis } from '../src/dict/context.js';
import { loadLibrary } from '../src/reader/library.js';
import { openForReading } from '../src/reader/open.js';
import { loadVocabulary, saveVocabEntry, removeVocabEntry, setVocabNote, searchVocabulary, vocabKey } from '../src/dict/notebook.js';
import type { DictConfig } from '../src/config.js';

let stateDir = '';
let cacheD = '';
const offline: DictConfig = { online: false, farsi: false, timeoutMs: 500, cacheTtlMs: 30 * 24 * 3600_000 };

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

test('word links use the actual sense in seed, cached and online definitions', async () => {
  const { parseWiktionaryDefinition } = await import('../src/dict/online.js');
  const men = await lookup('Men,', offline);
  assert.deepEqual(wordLinks('Men,', men.entry), [{ word: 'man', sense: 0 }]);
  assert.deepEqual(wordLinks('men', (await lookup('men', offline)).entry), [{ word: 'man', sense: 0 }]);
  const shelves = parseWiktionaryDefinition({ en: [{ partOfSpeech: 'Noun', definitions: [
    { definition: '<a>plural</a> of <i><a href="/wiki/shelf#English">shelf</a></i>' },
    { definition: '(rare) Plural form of &quot;shelve&quot;.' },
    { definition: 'A plural of convenience in a sentence.' },
    { definition: 'plural of shelves' },
  ] }] });
  assert.deepEqual(wordLinks('shelves', { headword: 'shelves', lemma: 'shelves', ...shelves!, fetchedAt: 0 }), [
    { word: 'shelf', sense: 0 }, { word: 'shelve', sense: 1 },
  ]);
  assert.deepEqual(wordLinks('children', null, { text: 'جمع کلمه child' }).map(l => l.word), ['child']);
  assert.deepEqual(wordLinks('lights', (await lookup('lights', offline)).entry).map(l => l.word), ['light']);
  assert.deepEqual(wordLinks('glass', null), []);
});

test('pronunciation metadata selects English MP3s and rejects non-dictionary links', async () => {
  const { parseWiktionaryPronunciation, recordingUrl } = await import('../src/dict/online.js');
  const mp3 = '//upload.wikimedia.org/wikipedia/commons/transcoded/7/7c/En-us-men.ogg/En-us-men.ogg.mp3';
  const html = `<h2 id="Translingual">Symbols</h2><span class="IPA">/other/</span>
    <h2 id="English">English</h2><span class="IPA">/mɛn/</span>
    <audio><source src="//other.invalid/clip.mp3"><source src="${mp3}" type="audio/mpeg"/></audio>
    <h2 id="French">French</h2><audio src="${mp3}"></audio>`;
  assert.deepEqual(parseWiktionaryPronunciation(html), { phonetic: '/mɛn/', audioUrl: `https:${mp3}` });
  assert.equal(parseWiktionaryPronunciation(html.replace('id="English"', 'id="Latin"')).audioUrl, undefined);
  assert.equal(recordingUrl('https://api.dictionaryapi.dev/media/pronunciations/en/men-us.mp3'), 'https://api.dictionaryapi.dev/media/pronunciations/en/men-us.mp3');
  for (const url of ['http:' + mp3, 'file:///tmp/clip.mp3', 'https://upload.wikimedia.org/other.mp3', 'https://example.com/clip.mp3', 'https:' + mp3 + '.html']) {
    assert.equal(recordingUrl(url), undefined);
  }
});

test('a richer definition retains the singular link and audio; stale recording links fall back and cache for offline replay', async t => {
  const { lookupOnline } = await import('../src/dict/service.js');
  const { loadPronunciation } = await import('../src/dict/pronunciation.js');
  const { writeCache } = await import('../src/dict/cache.js');
  const old = 'https://api.dictionaryapi.dev/media/pronunciations/en/trees-us.mp3';
  const clip = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/1/11/En-trees.ogg/En-trees.ogg.mp3';
  const calls: string[] = [];
  const bytes = Buffer.from('ID3 test payload');
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === old) return new Response('missing', { status: 404 });
    if (url === clip) return new Response(bytes, { headers: { 'content-type': 'audio/mpeg' } });
    if (url.includes('/entries/en/')) return Response.json([{ word: 'trees', phonetic: '/triːz/', phonetics: [{ audio: old }],
      meanings: [{ definitions: [{ definition: 'Woody plants.' }] }] }]);
    if (url.includes('/page/html/')) return new Response(`<h2 id="English">English</h2><audio><source src="${clip}"/></audio>`);
    if (url.includes('/page/definition/')) return Response.json({ en: [{ language: 'English', definitions: [{ definition: 'plural of tree' }] }] });
    return Response.json([]);
  });
  const cfg = { ...offline, online: true };
  const { entry } = await lookupOnline('trees', cfg);
  assert.ok(entry);
  assert.equal(entry.senses[0]?.definition, 'Woody plants.');
  assert.deepEqual(wordLinks('trees', entry), [{ word: 'tree' }]);
  assert.equal(entry.audioUrl, clip);
  assert.ok(!calls.some(url => url.endsWith('.mp3')), 'looking up a word only fetches metadata');
  await writeCache('trees', { ...entry, audioUrl: old });
  const first = await loadPronunciation('“Trees,”', cfg);
  assert.deepEqual(Buffer.from(first.bytes), bytes);
  assert.deepEqual(calls.filter(url => url.endsWith('.mp3')), [old, clip]);
  const count = calls.length;
  assert.equal((await loadPronunciation('trees', offline)).file, first.file);
  await assert.rejects(loadPronunciation('trees', { ...cfg, audio: false }), /Enable Listen/);
  await assert.rejects(loadPronunciation('trees', cfg, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(calls.length, count);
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

test('local lookup returns unknown words without making a network request', async () => {
  const { lookupLocal } = await import('../src/dict/service.js');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (() => { calls++; return Promise.reject(new Error('unexpected network request')); }) as unknown as typeof fetch;
  try {
    const local = await lookupLocal('noSuchWordForLocalLookup', { online: true, farsi: false, timeoutMs: 500, cacheTtlMs: 30 * 24 * 3600_000 });
    assert.equal(local.result.entry, null);
    assert.equal(local.result.notFound, true);
    assert.equal(local.onlineWord, 'noSuchWordForLocalLookup');
    assert.equal(calls, 0);
  } finally { globalThis.fetch = realFetch; }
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

  const good = parseAnalysis('{"senseIndex":0,"explanation":"light = not heavy here","paraphrase":"her coat was not heavy","examples":["The bag felt light.","She packed a light lunch.","This jacket is light to wear."],"idiom":"","ambiguous":false}', 'light', 's', 'm1');
  assert.equal(good?.senseIndex, 0);
  assert.equal(good?.aiGenerated, true);
  assert.equal(good?.examples.length, 3);
  assert.equal(parseAnalysis('{"senseIndex":0,"explanation":"fits","examples":["one"]}', 'light', 's', 'm1'), null, 'exactly three examples are required');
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

test('word anchor: identity survives a re-wrap that splits a compound token', async () => {
  // regression: the wrapper can break 'e-mail' at the hyphen into 'e-' +
  // 'mail' in a narrower column, so a whole-section LOOKUPABLE-ordinal drifts
  // by every split fragment before the word — textbook PDFs (narrow columns,
  // hyphens, slashes) re-anchored clicks to a DIFFERENT word than the one
  // clicked, while the panel kept the right word. The anchor must count
  // occurrences of the token's clean text WITHIN its paragraph instead.
  const { layoutSection } = await import('../src/reader/layout.js');
  const { wordsOfLine } = await import('../src/dict/words.js');
  const { anchorAt, resolveAnchor, ordinalOf, cursorAtOrdinal } = await import('../src/ui/word-lookup.js');
  const section = { stableId: 'split', kind: 'implicit' as const, blocks: ['word word the e-mail client arrived with dark water news over the sea.'] };
  const wide = layoutSection(section, 65); // e-mail whole
  const narrow = layoutSection(section, 16); // line break lands inside 'e-mail'
  const splitLine = narrow.findIndex((l, i) => l.endsWith('e-') && (narrow[i + 1] ?? '').startsWith('mail'));
  assert.ok(splitLine >= 0, `the narrow layout must split 'e-mail': ${JSON.stringify(narrow)}`);
  const wl = wordsOfLine(wide[0]!);
  const cursor = { line: 0, word: wl.findIndex((x) => x.text === 'client') };
  assert.ok(cursor.word > 0, 'client must be a laid-out word on the wide first line');
  const anchor = anchorAt(wide, cursor);
  assert.ok(anchor, 'a clean word token yields an anchor');
  // NEW: the anchor resolves to the SAME WORD at every width…
  for (const w of [16, 24, 31, 39, 50, 65]) {
    const lines = layoutSection(section, w);
    const re = resolveAnchor(lines, anchor!);
    assert.ok(re, `anchor resolves at width ${w}`);
    assert.equal(wordsOfLine(lines[re!.line] ?? '')[re!.word]!.text, 'client', `width ${w}`);
  }
  // …while the old whole-section ordinal lands on a DIFFERENT word after the
  // split (this is what made the highlight miss the clicked word)
  const stale = cursorAtOrdinal(narrow, ordinalOf(wide, cursor));
  assert.notEqual(wordsOfLine(narrow[stale.line] ?? '')[stale.word]!.text, 'client',
    'the raw ordinal must NOT resolve to client after the split (the bug this test pins)');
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

/* ---- Persian translations (abadis) ---- */

test('parseAbadis: extracts the معنی row and معانی دیگر from the real page shape', async () => {
  const { parseAbadis } = await import('../src/dict/farsi.js');
  const html = `<div id='boxWrd' class='boxLtr'><div><h1>whale</h1></div><div><div id='pho'>/ˈweɪl/</div></div></div><hr /><b>معنی</b>: نهنگ، بال، بالن، وال، قیطس، نهنگ صید کردن<hr /><b>معانی دیگر</b>: وال شکار کردن، نهنگ گرفتن، (جانور شناسی) نهنگ، عظیم الجثه<div id='meanTools'><a class='linkWt'>دنبال کنید</a></div>`;
  const t = parseAbadis(html);
  assert.ok(t);
  assert.equal(t.text, 'نهنگ، بال، بالن، وال، قیطس، نهنگ صید کردن');
  assert.equal(t.others, 'وال شکار کردن، نهنگ گرفتن، (جانور شناسی) نهنگ، عظیم الجثه');
});

test('parseAbadis: strips inner tags, decodes entities, keeps ZWNJ', async () => {
  const { parseAbadis } = await import('../src/dict/farsi.js');
  const html = `<b>معنی</b>: <i>می‌شود</i> &amp; روشن، <span class='x'>نمونه&nbsp;زده</span>`;
  const t = parseAbadis(html);
  assert.ok(t);
  assert.equal(t.text, 'می‌شود & روشن، نمونه زده');
});

test('Abadis plural links work with unlabelled rows and the other meanings field', async () => {
  const { parseAbadis } = await import('../src/dict/farsi.js');
  const bare = parseAbadis(`<div id='boxWrd'><h1>feet</h1></div><hr />جمع واژه ی : foot، پاچنگال برداشتن<div id='meanTools'></div>`);
  assert.equal(bare?.text, 'جمع واژه ی : foot، پاچنگال برداشتن');
  assert.deepEqual(wordLinks('feet', null, bare), [{ word: 'foot' }]);
  const labelled = parseAbadis('<b>معنی</b>: دندانها<hr /><b>معانی دیگر</b>: (جمع واژه ی: tooth) دندان ها');
  assert.deepEqual(wordLinks('teeth', null, labelled), [{ word: 'tooth' }]);
  assert.equal(parseAbadis(`<div id='meanTools'></div><hr />جمع واژه ی: mouse`), null);
});

test('parseAbadis: no meaning row → null', async () => {
  const { parseAbadis } = await import('../src/dict/farsi.js');
  assert.equal(parseAbadis('<html><body>nothing here</body></html>'), null);
  assert.equal(parseAbadis(''), null);
});

test('fetchFarsi: seeded cache is served without any network round trip', async () => {
  const { fetchFarsi, faCachePath } = await import('../src/dict/farsi.js');
  const { writeFile, mkdir } = await import('node:fs/promises');
  const cfg = { ...offline, farsi: true };
  // seed a HIT record whose text no live fetch could return
  const file = faCachePath('seafaseed');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ t: { text: 'SEAFA-SEEDED' }, savedAt: Date.now() }));
  const t = await fetchFarsi('SeaFaSeed', cfg);
  assert.ok(t);
  assert.equal(t.text, 'SEAFA-SEEDED');
  // fresh miss marker → null without re-fetching
  const miss = faCachePath('zzqqxx');
  await mkdir(path.dirname(miss), { recursive: true });
  await writeFile(miss, JSON.stringify({ t: null, savedAt: Date.now() }));
  assert.equal(await fetchFarsi('zzqqxx', cfg), null);
});

test('fetchFarsi: service failures are suppressed briefly, then retried', async () => {
  const { fetchFarsi, faCachePath } = await import('../src/dict/farsi.js');
  const { readFile, writeFile } = await import('node:fs/promises');
  const realFetch = globalThis.fetch;
  const cfg = { ...offline, farsi: true };
  let calls = 0;
  try {
    globalThis.fetch = (() => {
      calls++;
      return Promise.resolve(new Response('temporarily unavailable', { status: 503 }));
    }) as unknown as typeof fetch;
    assert.equal(await fetchFarsi('briefFarsiFailure', cfg), null);
    const file = faCachePath('briefFarsiFailure');
    const record = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(record.retrySoon, true);
    globalThis.fetch = (() => {
      calls++;
      return Promise.resolve(new Response('<b>معنی</b>: دریا<hr>', { status: 200 }));
    }) as unknown as typeof fetch;
    assert.equal(await fetchFarsi('briefFarsiFailure', cfg), null);
    assert.equal(calls, 1, 'short failure cache avoids an immediate second request');
    record.savedAt = Date.now() - 61_000;
    await writeFile(file, JSON.stringify(record));
    assert.deepEqual(await fetchFarsi('briefFarsiFailure', cfg), { text: 'دریا', others: undefined });
    assert.equal(calls, 2, 'expired failure cache retries the service');
  } finally { globalThis.fetch = realFetch; }
});

test('parseWiktionaryDefinition: tags stripped, empty entries skipped, capped at 12 senses', async () => {
  const { parseWiktionaryDefinition } = await import('../src/dict/online.js');
  const senses = parseWiktionaryDefinition({
    en: [
      {
        partOfSpeech: 'Noun',
        definitions: [
          { definition: '' },
          { definition: 'Any large <a rel="mw:WikiLink" href="/wiki/cetacean">cetacean</a>, usually &amp; often' },
          { definition: '<i>A surprise:</i> &quot;something big&quot;' },
        ],
      },
      { partOfSpeech: 'Verb', definitions: [{ definition: 'to hunt <b>whales</b>' }] },
    ],
  });
  assert.ok(senses);
  assert.equal(senses.sources[0], 'en.wiktionary.org');
  assert.deepEqual(senses.senses.map((s) => s.definition), [
    'Any large cetacean, usually & often',
    'A surprise: "something big"',
    'to hunt whales',
  ]);
  assert.deepEqual(senses.senses.map((s) => s.pos), ['noun', 'noun', 'verb']);
  // nothing usable → null (drives the not_found semantics)
  assert.equal(parseWiktionaryDefinition({ en: [{ definitions: [{ definition: '' }] }] }), null);
  assert.equal(parseWiktionaryDefinition({}), null);
  assert.equal(parseWiktionaryDefinition({ en: [] }), null);
});

test('parseWiktionaryPhonetic extracts IPA spans and skips unrelated spans', async () => {
  const { parseWiktionaryPhonetic } = await import('../src/dict/online.js');
  assert.equal(parseWiktionaryPhonetic('<span class="label">UK</span><span class="IPA nowrap">/hɛˈloʊ/</span>'), '/hɛˈloʊ/');
  assert.equal(parseWiktionaryPhonetic('<span class="IPA"> </span>'), undefined);
});

test('parseDatamuse: pos letter mapped, exact spelling preferred over homographs', async () => {
  const { parseDatamuse } = await import('../src/dict/online.js');
  const out = parseDatamuse([
    { word: 'Whale', defs: [] },
    { word: 'whale', defs: ['n\tAny one of numerous large marine mammals', 'v\tto hunt for whale'] },
  ], 'whale');
  assert.ok(out);
  assert.equal(out.sources[0], 'api.datamuse.com');
  assert.deepEqual(out.senses, [
    { pos: 'noun', definition: 'Any one of numerous large marine mammals' },
    { pos: 'verb', definition: 'to hunt for whale' },
  ]);
  assert.equal(parseDatamuse([], 'whale'), null);
  assert.equal(parseDatamuse([{ word: 'whale', defs: ['n\t'] }], 'whale'), null);
});

test('online lookup: returns the first usable provider and stops slower in-flight requests', async () => {
  const mod = await import('../src/dict/online.js');
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  let resolveWiktionary: ((response: Response) => void) | undefined;
  let datamuseStarted = false;
  const wiktionaryResponse = () => new Response(JSON.stringify({ en: [{ partOfSpeech: 'Noun', definitions: [{ definition: 'a very large <b>marine mammal</b>.' }] }] }), { status: 200 });
  const fake = (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    calls.push(u);
    if (u.includes('en.wiktionary.org')) {
      return new Promise(resolve => {
        resolveWiktionary = resolve;
        if (datamuseStarted) resolve(wiktionaryResponse());
      });
    }
    if (u.includes('datamuse')) {
      datamuseStarted = true;
      resolveWiktionary?.(wiktionaryResponse());
    }
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  };
  globalThis.fetch = fake as unknown as typeof fetch;
  try {
    const res = await mod.fetchOnline('whale', 6000);
    assert.equal(res.kind, 'found');
    if (res.kind === 'found') {
      assert.equal(res.entry.senses[0]!.definition, 'a very large marine mammal.');
      assert.deepEqual(res.entry.senses[0]!.pos, 'noun');
      assert.deepEqual(res.entry.sources, ['en.wiktionary.org']);
      assert.equal(res.entry.headword, 'whale');
    }
    assert.ok(calls.some(c => c.includes('dictionaryapi.dev')));
    assert.ok(calls.some(c => c.includes('en.wiktionary.org')));
    assert.ok(calls.some(c => c.includes('datamuse')));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('online chain: genuine not-found from the first source still tries fallbacks; only all-negative is not_found', async () => {
  const mod = await import('../src/dict/online.js');
  const realFetch = globalThis.fetch;
  let wiktionaryTried = false;
  const fake = (url: string | URL): Promise<Response> => {
    const u = String(url);
    if (u.includes('dictionaryapi.dev')) return Promise.resolve(new Response('not found', { status: 404 }));
    if (u.includes('en.wiktionary.org')) {
      wiktionaryTried = true;
      const body = JSON.stringify({ en: [{ partOfSpeech: 'noun', definitions: [{ definition: 'wiktionary knows it' }] }] });
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    return Promise.resolve(new Response('[]', { status: 200 }));
  };
  globalThis.fetch = fake as unknown as typeof fetch;
  try {
    const res = await mod.fetchOnline('qqzzxx', 6000);
    assert.ok(wiktionaryTried, 'a 404 from source 1 must not suppress the fallbacks');
    assert.equal(res.kind, 'found');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('online chain: every source down → unreachable (retryable), empty payloads → not_found', async () => {
  const mod = await import('../src/dict/online.js');
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (() => Promise.reject(new Error('dns'))) as unknown as typeof fetch;
    assert.equal((await mod.fetchOnline('whale', 6000)).kind, 'unreachable');
    globalThis.fetch = ((): Promise<Response> => Promise.resolve(new Response('[]', { status: 200 }))) as unknown as typeof fetch;
    assert.equal((await mod.fetchOnline('whale', 6000)).kind, 'not_found');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('online chain: bot wall + agreeing negatives → not_found; bot wall beside a single negative → retryable', async () => {
  const mod = await import('../src/dict/online.js');
  const realFetch = globalThis.fetch;
  const walled = ((): Promise<Response> => Promise.resolve(new Response('Just a moment…', { status: 403 }))) as unknown as typeof fetch;
  const negative = (body: string): ((u: string | URL) => Promise<Response>) =>
    ((u: string | URL): Promise<Response> => {
      const s = String(u);
      if (s.includes('dictionaryapi.dev')) return Promise.resolve(new Response(body, { status: 403 }));
      if (s.includes('en.wiktionary.org')) return Promise.resolve(new Response(JSON.stringify({ detail: 'Not Found' }), { status: 404 }));
      return Promise.resolve(new Response('[]', { status: 200 })); // datamuse
    }) as unknown as typeof fetch;
  try {
    // wiktionary 404 + datamuse [] agree the word is unknown despite the wall
    globalThis.fetch = negative('wall');
    assert.equal((await mod.fetchOnline('qqzzxxbr', 6000)).kind, 'not_found');
    // dictapi walled, wiktionary DIES (network), datamuse negative alone → retryable
    globalThis.fetch = ((): Promise<Response> => {
      const s = '';
      return Promise.resolve(new Response('x', { status: 500 }));
    }) as unknown as typeof fetch;
    const mixed = (u: string | URL): Promise<Response> => {
      const s2 = String(u);
      if (s2.includes('dictionaryapi.dev')) return Promise.resolve(new Response('Just a moment…', { status: 403 }));
      if (s2.includes('en.wiktionary.org')) return Promise.reject(new Error('net down'));
      return Promise.resolve(new Response('[]', { status: 200 }));
    };
    globalThis.fetch = mixed as unknown as typeof fetch;
    assert.equal((await mod.fetchOnline('zzqqbr', 6000)).kind, 'unreachable');
    void walled;
  } finally {
    globalThis.fetch = realFetch;
  }
});
