/** Local library: registration, cache reuse without re-download, deletion leaves nothing behind. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadLibrary, upsertLibrary, removeLibrary, syncLibraryProgress } from '../src/reader/library.js';
import { saveProgress, loadProgress } from '../src/reader/persistence.js';
import { openForReading } from '../src/reader/open.js';
import { applyTerminalFont } from '../src/reader/fonts.js';

let stateDir = '';
let cacheDir = '';

test.before(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), 'bookfind-lib-state-'));
  cacheDir = await mkdtemp(path.join(tmpdir(), 'bookfind-lib-cache-'));
  process.env.BOOKFIND_STATE = stateDir;
  process.env.BOOKFIND_CACHE = cacheDir;
});

test.after(async () => {
  delete process.env.BOOKFIND_STATE;
  delete process.env.BOOKFIND_CACHE;
  await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
  await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined);
});

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

test('library: upsert preserves addedAt, updates lastOpenedAt, syncs progress position', async () => {
  assert.deepEqual(Object.keys(await loadLibrary()), []);
  upsertLibrary({ bookId: 'b1', url: 'https://x.example/book.txt', sourceUrl: 'https://x.example/book', format: 'txt', sizeBytes: 100, sections: 10, title: 'First' });
  await flush();
  const first = (await loadLibrary()).b1!;
  assert.equal(first.title, 'First');
  upsertLibrary({ bookId: 'b1', url: 'https://x.example/book.txt', sourceUrl: 'https://x.example/book', format: 'txt', sizeBytes: 120, sections: 10, author: 'A. Author' });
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

test('cache reuse: openForReading serves the local copy without any network', async () => {
  const raw = new TextEncoder().encode('Cached book text.\n\nSecond paragraph of the cached copy.');
  const dir = path.join(cacheDir, 'content', 'cached1');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'raw.bin'), raw);
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ effectiveUrl: 'https://cache-hit.example/book.txt', requestUrl: 'https://cache-hit.example/book', title: 'Cached Title', author: 'C. Author', savedAt: Date.now() }));

  // DNS for cache-hit.example would fail if the pipeline tried to fetch — passing proves no network
  const out = await openForReading('cached1', 'https://cache-hit.example/book');
  assert.equal(out.doc.format, 'txt');
  assert.equal(out.doc.meta.title, 'Cached Title');
  assert.equal(out.doc.meta.author, 'C. Author');
  assert.ok(out.doc.sections[0]!.blocks.join(' ').includes('Cached book text'));
  await flush();
  assert.ok((await loadLibrary()).cached1, 'opening registers the book in the library');
});

test('stale cache (no meta.json) is not trusted — open attempts the network and fails cleanly', async () => {
  const dir = path.join(cacheDir, 'content', 'stale1');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'raw.bin'), new TextEncoder().encode('old junk'));
  await assert.rejects(() => openForReading('stale1', 'https://nonexistent-host-9f3b.example/book.txt'));
});

test('removeLibrary deletes the entry, the cached content, and the progress', async () => {
  upsertLibrary({ bookId: 'b2', url: 'https://x.example/2', sourceUrl: 'https://x.example/2', format: 'txt', sizeBytes: 5, sections: 2 });
  saveProgress({ bookId: 'b2', format: 'txt', fingerprint: 'fp', location: { sectionId: 's:0', sectionIdx: 1, lineOff: 0 }, updatedAt: Date.now() });
  await flush();
  const contentDir = path.join(cacheDir, 'content', 'b2');
  await mkdir(contentDir, { recursive: true });
  await writeFile(path.join(contentDir, 'raw.bin'), Buffer.from([1, 2, 3]));
  await writeFile(path.join(contentDir, 'meta.json'), JSON.stringify({ effectiveUrl: 'https://x.example/2', requestUrl: 'u', savedAt: 1 }));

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
