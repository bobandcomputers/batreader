import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jaroWinkler, tokenDice, titleSimilarity, authorSimilarity } from '../src/rank/similarity.js';
import { canonicalUrl } from '../src/rank/stage-c.js';
import { parseQuery } from '../src/normalize.js';
import { stageB } from '../src/rank/stage-b.js';

test('jaroWinkler sanity: identical strings = 1, unrelated ≈ low', () => {
  assert.equal(jaroWinkler('hallo', 'hallo'), 1);
  assert.ok(jaroWinkler('martha', 'marhta') > 0.9);
  assert.ok(jaroWinkler('book', 'brick') < 0.8);
});

test('tokenDice: order-free token overlap', () => {
  assert.equal(tokenDice('the return of the king', 'king return of the the'), 1);
  assert.ok(tokenDice('alice wonderland', 'alice s adventures in wonderland') > 0.3);
});

test('titleSimilarity handles minor noise', () => {
  assert.ok(titleSimilarity('the hobbit there and back again', 'the hobbit') > 0.6);
  assert.ok(titleSimilarity('completely unrelated thing', 'the hobbit') < 0.4);
});

test('authorSimilarity: surname + initials', () => {
  assert.ok(authorSimilarity('Tolkien, J.R.R.', 'J R R Tolkien') > 0.9);
  assert.ok(authorSimilarity('Mary Shelley', 'Shelley, Mary') >= 0.9);
  assert.ok(authorSimilarity('Tolkien', 'Rowling') < 0.6);
});

test('canonicalUrl strips trackers + normalizes', () => {
  assert.equal(canonicalUrl('http://www.example.com/Book/?utm_source=x&ref=y'), 'https://example.com/Book');
  assert.equal(canonicalUrl('https://example.com/Book'), 'https://example.com/Book');
});

test('stageB: exact hit places a verify-worthy frame into full-text bucket vs metadata miss', () => {
  const q = parseQuery('The Hobbit by Tolkien');
  const hit = stageB({ title: 'The Hobbit', url: 'https://archive.org/details/42', source: 'aria', authors: ['J. R. R. Tolkien'] }, q);
  const miss = stageB({ title: 'Blog about the Hobbit movie', url: 'https://blog.example.com/hobbit', source: 'duckduckgo' }, q);
  assert.ok(hit.relevance >= 0.85);
  assert.ok(hit.identity >= 0.85);
  assert.ok(miss.relevance < hit.relevance);
  assert.ok(miss.identity < 0.4);
});
