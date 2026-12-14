import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { Worker } from 'node:worker_threads';
import JSZip from 'jszip';
import { PNG } from 'pngjs';
import { libraryRows, shelfBook, shelfLayout } from '../src/ui/shelf.js';
import { visualWidth } from '../src/util/text.js';

const entry = {
  bookId: 'atlas', url: '/books/City_Atlas (True PDF).pdf', title: 'City_Atlas (True PDF)',
  format: 'pdf', sections: 10, addedAt: 1, lastOpenedAt: 2, sizeBytes: 4800,
};

test('a filename, a publisher title and an unread book keep their distinct meanings', () => {
  const unread = shelfBook(entry);
  assert.equal(unread.title, 'City Atlas');
  assert.equal(unread.url, '/books/City_Atlas (True PDF).pdf');
  assert.equal(unread.percent, undefined);
  const started = shelfBook({ ...entry, title: 'A_B, Volume I', lastSectionIdx: 0 });
  assert.equal(started.title, 'A_B, Volume I');
  assert.equal(started.percent, 0);
  const resume = shelfBook({ ...entry, lastSectionIdx: 3 });
  assert.equal(resume.percent, 30);
});

test('the shelf, compact catalog and empty state keep wide titles and actions inside the screen', () => {
  const books = Array.from({ length: 15 }, (_, i) => shelfBook({
    ...entry, bookId: `b${i}`, title: `航海記 ${i} ${'海'.repeat(40)}`, author: 'Ame\u0301lie 海', lastSectionIdx: i % 10,
  }));
  for (const [cols, rows, grid] of [[80, 24, true], [120, 40, true], [44, 14, false], [32, 24, false], [80, 10, false]] as const) {
    const layout = shelfLayout(cols, rows, books.length, false);
    const frame = libraryRows(layout, books, 14, 'Recent', new Map(), true, '', false);
    const plain = stripVTControlCharacters(frame.join('\n'));
    assert.equal(frame.length, rows);
    assert.ok(frame.every(line => visualWidth(line) === cols), `${cols}×${rows} overflow`);
    assert.equal(plain.includes('▀'), grid);
    assert.match(plain, /▸ 航海記 14/);
    assert.match(plain, /Enter Resume/);
    assert.match(plain, /\? Help/);
    const empty = libraryRows(shelfLayout(cols, rows, 0, false), [], 0, 'Recent', new Map(), true, '', false);
    assert.equal(empty.length, rows);
    assert.match(stripVTControlCharacters(empty.join('\n')), /Your shelf is empty/);
  }
});

test('the cover worker skips unreadable files, decodes the EPUB manifest cover and caches it beside the book', async ctx => {
  const directory = await mkdtemp(path.join(tmpdir(), 'batreader-covers-'));
  ctx.after(() => rm(directory, { recursive: true, force: true }));
  const dir = path.join(directory, 'atlas');
  await mkdir(dir);
  const cover = new PNG({ width: 1, height: 2 });
  cover.data.set([200, 10, 0, 255, 20, 35, 90, 255]);
  const zip = new JSZip();
  zip.file('META-INF/container.xml', '<container><rootfile full-path="Books/content.opf"/></container>');
  zip.file('Books/content.opf', '<package><manifest><item properties="cover-image" href="img/front%20page.png"/></manifest></package>');
  zip.file('Books/img/front page.png', PNG.sync.write(cover));
  await writeFile(path.join(dir, 'raw.bin'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const books = ['missing', 'atlas'].map(bookId => ({ bookId, format: 'epub' }));
  const worker = new Worker(new URL('../src/reader/cover-worker.ts', import.meta.url), {
    workerData: { directory, books, width: 1, height: 1 },
  });
  const results: { bookId: string; data: Uint8Array }[] = [];
  worker.on('message', message => results.push(message));
  const [code] = await once(worker, 'exit');
  assert.equal(code, 0);
  assert.deepEqual(results.map(result => result.bookId), ['atlas']);
  assert.deepEqual(Buffer.from(results[0].data), cover.data);
  const cached = PNG.sync.read(await readFile(path.join(dir, 'cover.png')));
  assert.deepEqual(cached.data.subarray(0, 4), cover.data.subarray(0, 4));
});
