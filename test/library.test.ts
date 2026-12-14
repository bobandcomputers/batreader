/** Local library: registration, saved-copy reuse after the file moves, deletion leaves nothing behind. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadLibrary, upsertLibrary, removeLibrary, syncLibraryProgress } from '../src/reader/library.js';
import { saveProgress, loadProgress } from '../src/reader/persistence.js';
import { openForReading } from '../src/reader/open.js';
import { importLocalBook } from '../src/reader/import.js';
import { applyTerminalFont } from '../src/reader/fonts.js';

let stateDir = '';
let cacheDir = '';

test.before(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), 'batreader-lib-state-'));
  cacheDir = await mkdtemp(path.join(tmpdir(), 'batreader-lib-cache-'));
  process.env.BATREADER_STATE = stateDir;
  process.env.BATREADER_CACHE = cacheDir;
});

test.after(async () => {
  delete process.env.BATREADER_STATE;
  delete process.env.BATREADER_CACHE;
  await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
  await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined);
});

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

test('library: upsert preserves addedAt, updates lastOpenedAt, syncs progress position', async () => {
  assert.deepEqual(Object.keys(await loadLibrary()), []);
  upsertLibrary({ bookId: 'b1', url: '/books/first.txt', format: 'txt', sizeBytes: 100, sections: 10, title: 'First' });
  await flush();
  const first = (await loadLibrary()).b1!;
  assert.equal(first.title, 'First');
  upsertLibrary({ bookId: 'b1', url: '/books/first.txt', format: 'txt', sizeBytes: 120, sections: 10, author: 'A. Author' });
  await flush();
  const second = (await loadLibrary()).b1!;
  assert.equal(second.addedAt, first.addedAt, 'addedAt must survive re-open');
  assert.ok(second.lastOpenedAt >= first.lastOpenedAt);
  assert.equal(second.title, 'First', 'title persists when re-open lacks one');
  assert.equal(second.author, 'A. Author');

  saveProgress({ bookId: 'b1', format: 'txt', fingerprint: 'fp', location: { sectionId: 's:5', sectionIdx: 5, lineOff: 2 }, updatedAt: Date.now() });
  await flush();
  syncLibraryProgress('b1');
  await flush();
  assert.equal((await loadLibrary()).b1!.lastSectionIdx, 5);
});

test('openForReading rejects http(s) sources — batreader is local-only', async () => {
  await assert.rejects(
    () => openForReading('url1', 'https://example.com/book.txt'),
    /local files only/,
  );
});

test('reimport keeps the title, section count and reading position of a cataloged book', async () => {
  const file = path.join(cacheDir, 'Stone_House.TXT');
  await writeFile(file, 'A walk through the courtyard.\n\n'.repeat(24));
  const [first] = (await importLocalBook(file)).imported;
  assert.equal(first.title, 'Stone_House');
  const { bookId } = first;
  const opened = await openForReading(bookId, file);
  const sections = opened.doc.sections.length;
  assert.ok(sections > 1);
  await upsertLibrary({ bookId, url: file, format: 'txt', sizeBytes: 720, sections, title: 'The Stone House' });
  saveProgress({ bookId, fingerprint: opened.fingerprint, format: 'txt', location: { sectionIdx: 1, lineOff: 2 }, updatedAt: Date.now() });
  syncLibraryProgress(bookId);
  assert.equal((await importLocalBook(file)).imported[0].bookId, bookId);
  const entry = (await loadLibrary())[bookId];
  assert.equal(entry.title, 'The Stone House');
  assert.equal(entry.sections, sections);
  assert.equal(entry.lastSectionIdx, 1);
});

test('saved copy: opening once keeps the book readable even after the file is gone', async () => {
  const file = path.join(cacheDir, 'orig-book.txt');
  await writeFile(file, 'Cached book text.\n\nSecond paragraph of the saved copy.');
  const first = await openForReading('cached1', file);
  assert.equal(first.doc.format, 'txt');
  assert.ok(first.doc.sections[0]!.blocks.join(' ').includes('Cached book text'));
  await flush();
  assert.ok((await loadLibrary()).cached1, 'opening registers the book in the library');

  await unlink(file);
  const again = await openForReading('cached1', file);
  assert.equal(again.doc.format, 'txt');
  assert.ok(again.doc.sections[0]!.blocks.join(' ').includes('Cached book text'));
});

test('stale saved copy (no meta.json) is not trusted — the original file is read instead', async () => {
  const dir = path.join(cacheDir, 'content', 'stale1');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'raw.bin'), new TextEncoder().encode('old junk'));
  const file = path.join(cacheDir, 'stale-orig.txt');
  await writeFile(file, 'Fresh text from the real file.');
  const out = await openForReading('stale1', file);
  assert.ok(out.doc.sections[0]!.blocks.join(' ').includes('Fresh text'));
});

test('missing file and stale copy → clean failure', async () => {
  await assert.rejects(() => openForReading('gone1', path.join(cacheDir, 'never-existed.txt')), /not found/);
});

test('removeLibrary deletes the entry, the cached content, and the progress', async () => {
  upsertLibrary({ bookId: 'b2', url: '/books/2.txt', format: 'txt', sizeBytes: 5, sections: 2 });
  saveProgress({ bookId: 'b2', format: 'txt', fingerprint: 'fp', location: { sectionId: 's:0', sectionIdx: 1, lineOff: 0 }, updatedAt: Date.now() });
  await flush();
  const contentDir = path.join(cacheDir, 'content', 'b2');
  await mkdir(contentDir, { recursive: true });
  await writeFile(path.join(contentDir, 'raw.bin'), Buffer.from([1, 2, 3]));
  await writeFile(path.join(contentDir, 'meta.json'), JSON.stringify({ effectiveUrl: '/books/2.txt', requestUrl: '/books/2.txt', savedAt: 1 }));

  await removeLibrary('b2');
  assert.equal((await loadLibrary()).b2, undefined);
  assert.equal(await loadProgress('b2'), undefined);
  await assert.rejects(() => stat(contentDir), 'cached content must be gone');
});

test('font size rides the OSC 50 payload as "family size"', async () => {
  let sent = '';
  await applyTerminalFont('JetBrains Mono', { size: 18, env: { KITTY_WINDOW_ID: '1' }, write: (s) => { sent = s; } });
  assert.equal(sent, '\x1b]50;JetBrains Mono 18\x07');
  await applyTerminalFont('JetBrains Mono', { env: { KITTY_WINDOW_ID: '1' }, write: (s) => { sent = s; } });
  assert.equal(sent, '\x1b]50;JetBrains Mono\x07');
});
