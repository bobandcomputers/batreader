/** Main-functionality tests: in-book search, word lookup helpers, OCR args. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { findMatches } from '../src/reader/search.js';
import type { ReaderDocument } from '../src/reader/doc-model.js';
import { buildOcrArgs, DEFAULT_OCR } from '../src/reader/formats/pdf-ocr.js';

const doc: ReaderDocument = {
  bookId: 'b', format: 'txt', meta: {}, toc: [],
  sections: [
    { stableId: 's:0', kind: 'implicit', blocks: ['Call me Ishmael.', '', 'Some years ago—never mind how long.'] },
    { stableId: 's:1', kind: 'implicit', blocks: ['The whale surfaced. Moby Dick.'] },
  ],
  warnings: [],
};

test('findMatches: case-insensitive hit with navigable location', () => {
  const m = findMatches(doc, 'MOBY', 40);
  assert.equal(m.length, 1);
  assert.equal(m[0].sectionIdx, 1);
  assert.ok(m[0].excerpt.toLowerCase().includes('moby'));
});

test('findMatches: match in first section resolves to section 0, line 0', () => {
  const m = findMatches(doc, 'ishmael', 40);
  assert.equal(m.length, 1);
  assert.equal(m[0].sectionIdx, 0);
  assert.equal(m[0].lineOff, 0);
});

test('findMatches: too-short or absent queries return nothing', () => {
  assert.equal(findMatches(doc, 'x', 40).length, 0);
  assert.equal(findMatches(doc, 'queequeg', 40).length, 0);
});

test('reflowAnchor: word stays at the same on-screen slot after a reflow', async () => {
  const { reflowAnchor } = await import('../src/ui/word-lookup.js');
  // word at line 50, view at 45 → slot 5 (of 10-page view); after reflow the
  // word moves to line 120 → the view must open at 115, not snap to 0/45
  assert.equal(reflowAnchor(50, 45, 10, 120), 115);
  // slot preserved exactly (3 - 0 = 3 lines above the word)
  assert.equal(reflowAnchor(3, 0, 10, 200), 197);
  // never negative near the top
  assert.equal(reflowAnchor(2, 5, 10, 0), 0);
});

test('revealExplainScroll: buried AI block is scrolled into view, visible one is held', async () => {
  const { revealExplainScroll } = await import('../src/ui/word-lookup.js');
  // entry filled the 36-line window; the AI block starts at 37 — buried →
  // the window must open on the block, clamped to the scrollable range
  assert.equal(revealExplainScroll(0, 36, 68, 37), 32);
  // block already well on screen (≥5 lines visible) → the view holds still
  assert.equal(revealExplainScroll(30, 36, 68, 34), 30);
  // a lone first line at the window's bottom edge counts as buried, not visible
  assert.equal(revealExplainScroll(0, 36, 68, 34), 32);
  // short entry + explanation: everything fits → nothing moves
  assert.equal(revealExplainScroll(0, 36, 20, 8), 0);
  // no block (loading/notfound) → at most clamp to the current range
  assert.equal(revealExplainScroll(9, 36, 20, -1), 0);
});

test('findWordOnPage: prefix typeahead scoped to the visible page', async () => {
  const { findWordOnPage } = await import('../src/ui/word-lookup.js');
  const lines = [
    '## Chapter One',           // 0 heading (## not lookupable)
    '',                         // 1 blank
    'The whale sank below the', // 2
    'surface and the crew',     // 3
    'watched the dark water.',  // 4
    'Far away, a second whale', // 5  (beyond a 5-line page)
    'surfaced quietly.',        // 6
  ];
  const hit = findWordOnPage(lines, 0, 5, 'wha');
  assert.deepEqual(hit?.match, { line: 2, word: 1 });
  assert.equal(hit?.count, 1);
  const the = findWordOnPage(lines, 0, 5, 'the');
  assert.deepEqual(the?.match, { line: 2, word: 0 });
  assert.equal(the?.count, 4); // 'The'(l2), 'the'(l2), 'the'(l3), 'the'(l4)
  // scope: 'surfaced' lives beyond a 5-line page → not found
  assert.equal(findWordOnPage(lines, 0, 5, 'surfaced'), null);
  const off = findWordOnPage(lines, 5, 2, 'surf');
  assert.deepEqual(off?.match, { line: 6, word: 0 });
  // punctuation stripped before matching ('water.' → 'water')
  assert.deepEqual(findWordOnPage(lines, 0, 5, 'water')?.match, { line: 4, word: 3 });
  // empty/blank prefix moves nothing
  assert.equal(findWordOnPage(lines, 0, 5, ''), null);
  assert.equal(findWordOnPage(lines, 0, 5, '  '), null);
  assert.equal(findWordOnPage(lines, 0, 5, 'zzz'), null);
});
