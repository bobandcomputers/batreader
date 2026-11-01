/** Landing-page resolution: URL mapping + archive file selection. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLanding, pickArchiveFile, archiveDownloadUrl, gutenbergTextUrl } from '../src/reader/resolve.js';

test('parseLanding: archive.org details/stream/download pages resolve to the item', () => {
  assert.deepEqual(parseLanding('https://archive.org/details/frankenstein0000mary_m2b8'), { kind: 'archive', itemId: 'frankenstein0000mary_m2b8' });
  assert.deepEqual(parseLanding('https://www.archive.org/stream/foo_2021/bar'), { kind: 'archive', itemId: 'foo_2021' });
  assert.deepEqual(parseLanding('https://archive.org/download/some-id/file.txt'), { kind: 'archive', itemId: 'some-id' });
});

test('parseLanding: gutenberg ebook pages resolve, files/ paths do not', () => {
  assert.deepEqual(parseLanding('https://www.gutenberg.org/ebooks/84'), { kind: 'gutenberg', ebookId: '84' });
  assert.deepEqual(parseLanding('https://gutenberg.org/ebooks/1342.kindle.images'), { kind: 'gutenberg', ebookId: '1342' });
  assert.deepEqual(parseLanding('https://www.gutenberg.org/files/84/84-0.txt'), { kind: 'none' });
});

test('parseLanding: content URLs and garbage pass through untouched', () => {
  assert.equal(parseLanding('https://example.com/book.txt').kind, 'none');
  assert.equal(parseLanding('https://archive.org/about').kind, 'none');
  assert.equal(parseLanding('not a url').kind, 'none');
});

test('pickArchiveFile: prefers djvu full text over other txt, then epub, then pdf', () => {
  const files = [
    { name: 'cover.jpg', format: 'JPEG' },
    { name: 'book.pdf', format: 'Text PDF', size: '8000000' },
    { name: 'book.epub', format: 'EPUB', size: '500000' },
    { name: 'book_djvu.txt', format: 'Text', size: '400000' },
  ];
  assert.equal(pickArchiveFile(files), 'book_djvu.txt');
});

test('pickArchiveFile: falls back to epub then pdf when no text exists', () => {
  const epubOnly = pickArchiveFile([{ name: 'a.pdf' }, { name: 'b.epub' }]);
  assert.equal(epubOnly, 'b.epub');
  const pdfOnly = pickArchiveFile([{ name: 'a.pdf' }, { name: 'a_abbyy.gz' }]);
  assert.equal(pdfOnly, 'a.pdf');
  assert.equal(pickArchiveFile([{ name: 'meta.xml' }]), undefined);
});

test('download URL builders are stable and encoded', () => {
  assert.equal(archiveDownloadUrl('some id', 'book_djvu.txt'), 'https://archive.org/download/some%20id/book_djvu.txt');
  assert.equal(gutenbergTextUrl('84'), 'https://www.gutenberg.org/cache/epub/84/pg84.txt');
});
