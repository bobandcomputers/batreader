import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sniff, looksLikeEpubZip } from '../src/verify/sniff.js';

test('sniff: pdf magic bytes regardless of content-type', () => {
  const b = new TextEncoder().encode('%PDF-1.7 binary(pdf data)');
  assert.equal(sniff(b, 'text/html'), 'pdf'); // liar content-type must lose
});

test('sniff: zip/epub magic', () => {
  const b = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  assert.equal(sniff(b, 'application/octet-stream'), 'zip');
});

test('sniff: html from doctype, untrusted extension', () => {
  const b = new TextEncoder().encode('<!DOCTYPE html><html><body>hello</body></html>');
  assert.equal(sniff(b, 'application/pdf'), 'html'); // liar extension/ct must lose
});

test('sniff: plain text', () => {
  const b = new TextEncoder().encode('Once upon a time there was a knight. '.repeat(30));
  assert.equal(sniff(b), 'text');
});

test('sniff: binary garbage', () => {
  const b = new Uint8Array([0, 159, 146, 150, 0, 255, 254, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sniff(b, undefined), 'binary');
});

test('looksLikeEpubZip needs container.xml', () => {
  assert.ok(looksLikeEpubZip(['META-INF/container.xml', 'mimetype', 'EPUB/index.xhtml']));
  assert.ok(!looksLikeEpubZip(['random.bin']));
});
