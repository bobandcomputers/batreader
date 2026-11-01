/** Main-functionality tests: in-book search, result filters/freshness, OCR args. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { findMatches } from '../src/reader/search.js';
import type { ReaderDocument } from '../src/reader/doc-model.js';
import { buildOcrArgs, DEFAULT_OCR } from '../src/reader/formats/pdf-ocr.js';
import { filterRows, freshness } from '../src/ui/result-list.js';
import type { RankedResult, SearchResult } from '../src/rank/types.js';
import type { AvailabilityRecord } from '../src/verify/types.js';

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

function fakeResult(status?: AvailabilityRecord['status']): RankedResult {
  const availability: AvailabilityRecord | undefined = status
    ? { status, accessMethods: [], formats: [], contentKind: 'unknown', checkedAt: Date.now(), confidence: 'verified', evidence: [], canonicalUrl: 'https://a.example.com/b' }
    : undefined;
  return {
    key: 'k', frames: [{ title: 't', url: 'https://a.example.com/b', source: 's' } as SearchResult],
    title: 't', authors: [], editionKind: 'other' as never,
    availability,
    scores: { relevance: 1, identity: 1, availability: 1, source: 1, suitability: 1, final: 1 },
    reasonCodes: [] as never[], eligible: true,
  };
}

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

test('filterRows: fulltext / download / online stay distinct', () => {
  const rows = [fakeResult('FULL_TEXT'), fakeResult('DIRECT_DOWNLOAD'), fakeResult('ONLINE_READER'), fakeResult()];
  assert.deepEqual(filterRows(rows, 'all').length, 4);
  assert.deepEqual(filterRows(rows, 'fulltext').map((r) => r.availability?.status), ['FULL_TEXT']);
  assert.deepEqual(filterRows(rows, 'download').map((r) => r.availability?.status), ['DIRECT_DOWNLOAD']);
  assert.deepEqual(filterRows(rows, 'online').map((r) => r.availability?.status), ['ONLINE_READER']);
});

test('freshness: compact age, stale beyond TTL', () => {
  const now = Date.now();
  assert.equal(freshness(now - 30_000, now), '30s');
  assert.equal(freshness(now - 5 * 60_000, now), '5m');
  assert.equal(freshness(now - 3 * 3600_000, now), '3h');
  assert.equal(freshness(now - 2 * 86400_000, now), '2d');
  assert.match(freshness(now - 9 * 86400_000, now), /stale$/);
  assert.equal(freshness(undefined, now), '');
});

test('buildOcrArgs: bounded, language-configurable, opt-in command shape', () => {
  const args = buildOcrArgs('/tmp/in.pdf', '/tmp/out.pdf', DEFAULT_OCR);
  assert.ok(args.includes('--skip-text'));
  assert.equal(args[args.indexOf('--language') + 1], 'eng');
  assert.equal(args[args.indexOf('--pages') + 1], '1-60');
  assert.equal(args.at(-2), '/tmp/in.pdf');
  assert.equal(args.at(-1), '/tmp/out.pdf');
});
