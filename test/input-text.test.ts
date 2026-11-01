/** Paste-safe input chunks: multi-char pastes append, control bytes never do. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { printableChunk } from '../src/ui/input-text.js';

test('printableChunk: pasted multi-character text passes whole', () => {
  assert.equal(printableChunk('war and peace'), 'war and peace');
  assert.equal(printableChunk('/home/bob/My Book.txt'), '/home/bob/My Book.txt');
  assert.equal(printableChunk('“quoted” — em'), '“quoted” — em');
});

test('printableChunk: newlines collapse to spaces, control chars stripped', () => {
  assert.equal(printableChunk('line1\nline2\r\nline3'), 'line1 line2 line3');
  assert.equal(printableChunk('ab\x1bcd'), 'abcd');
  assert.equal(printableChunk('a\x00b\x7fc'), 'abc');
});

test('printableChunk: empty/control-only chunks are rejected', () => {
  assert.equal(printableChunk(''), null);
  assert.equal(printableChunk('\n\r\n'), '  ', 'each line break becomes a space — never null');
  assert.equal(printableChunk('\x00\x1f'), null);
});
