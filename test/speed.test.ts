/** RSVP tokenization: ORP fixation, pause pacing, line mapping, backward walk. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { orpIndex, pauseMultiplier, tokenizeLines, previousTokens } from '../src/reader/speed.js';
import { layoutSection } from '../src/reader/layout.js';

test('orpIndex: fixation point moves right as words lengthen', () => {
  assert.equal(orpIndex('a'), 0);
  assert.equal(orpIndex('hello'), 1);
  assert.equal(orpIndex('beautiful'), 2);
  assert.equal(orpIndex('extraordinary'), 3);
  assert.equal(orpIndex('internationalization'), 4);
});

test('pauseMultiplier: sentence ends breathe longer than clause ends, long words slightly longer', () => {
  assert.ok(pauseMultiplier('word') === 1);
  assert.ok(pauseMultiplier('end.') > pauseMultiplier('clause,'));
  assert.ok(pauseMultiplier('clause,') > pauseMultiplier('plain'));
  assert.ok(pauseMultiplier('extraordinarily') >= 1.3);
  assert.ok(pauseMultiplier('end.') >= 2.4);
});

test('tokenizeLines: words keep their source line for progress sync', () => {
  const lines = ['first line here', '', 'second line'];
  const tokens = tokenizeLines(lines);
  assert.deepEqual(tokens.map((t) => t.word), ['first', 'line', 'here', 'second', 'line']);
  assert.equal(tokens[0]!.lineIdx, 0);
  assert.equal(tokens[3]!.lineIdx, 2);
});

test('tokenizeLines: blank line extends the previous word pause (paragraph break)', () => {
  const tokens = tokenizeLines(['end.', '', 'next']);
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0]!.pause, 3.0);
  assert.equal(tokens[1]!.pause, 1);
});

test('tokenizeLines: heading markers stripped, fromLine skips earlier content', () => {
  const lines = ['## Chapter One', 'The beginning.', 'more text'];
  const all = tokenizeLines(lines);
  assert.ok(all.every((t) => !t.word.startsWith('#')));
  assert.equal(all[0]!.word, 'Chapter');

  const resumed = tokenizeLines(lines, 2);
  assert.deepEqual(resumed.map((t) => t.word), ['more', 'text']);
  assert.equal(resumed[0]!.lineIdx, 2);
});

test('previousTokens: steps back to the nearest section with words, skipping empty ones', () => {
  const sections = [
    { blocks: ['words in section zero here'] },
    { blocks: [] },                       // token-less: must be skipped
    { blocks: ['section two has text'] },
  ];
  const back = previousTokens(sections, 40, 2, layoutSection);
  assert.equal(back?.secIdx, 0);          // section 1 is empty → land in section 0
  assert.ok(back!.tokens.length > 0);
  assert.equal(previousTokens(sections, 40, 0, layoutSection), null); // nothing before the first
});
