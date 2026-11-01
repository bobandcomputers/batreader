import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldTitle, romanFold, parseQuery, tryIsbn, detectEdition, splitSubtitle } from '../src/normalize.js';

test('foldTitle: punctuation, apostrophes, case, punctuation-melt', () => {
  assert.equal(foldTitle('Alice’s Adventures in Wonderland'), 'alice s adventures in wonderland');
  assert.equal(foldTitle('Vol. 2 — The Return!!'), 'vol 2 the return');
  assert.equal(foldTitle('A & B'), 'a and b');
});

test('romanFold: roman numerals → digits (case preserved; foldTitle lowercases)', () => {
  assert.equal(romanFold('Foundation and Empire I'), 'Foundation and Empire 1');
  assert.equal(romanFold('Chapter IV'), 'Chapter 4');
  assert.equal(romanFold('mixx'), 'mixx'); // not roman
});

test('splitSubtitle: colon-split into title+subtitle', () => {
  const r = splitSubtitle('The Hobbit: There and Back Again');
  assert.equal(r.title, 'The Hobbit');
  assert.ok(r.subtitle!.length > 3);
  assert.equal(splitSubtitle('Clean Title').subtitle, undefined);
});

test('tryIsbn: accepts valid ISBN-10 and ISBN-13, rejects garbage', () => {
  assert.equal(tryIsbn('0306406152'), '9780306406157');
  assert.equal(tryIsbn('978-0-306-40615-7'), '9780306406157');
  assert.equal(tryIsbn('0306406153'), undefined); // bad check digit
  assert.equal(tryIsbn('hello'), undefined);
});

test('parseQuery: title by author', () => {
  const q = parseQuery('War and Peace by Leo Tolstoy');
  assert.equal(q.intent, 'title_author');
  assert.equal(q.title, 'War and Peace');
  assert.deepEqual(q.authors, ['Leo Tolstoy']);
});

test('parseQuery: comma form', () => {
  const q = parseQuery('Moby Dick, Herman Melville');
  assert.equal(q.intent, 'title_author');
  assert.equal(q.title, 'Moby Dick');
  assert.deepEqual(q.authors, ['Herman Melville']);
});

test('parseQuery: early language suffix parsed and stripped', () => {
  const q = parseQuery('Метаморфоз by Kafka in russian');
  assert.equal(q.language, 'ru');
  assert.equal(q.intent, 'title_author');
});

test('parseQuery: author-only for person-like input', () => {
  const q = parseQuery('Leo Tolstoy');
  assert.equal(q.intent, 'author_only');
});

test('detectEdition: summary flags and abridged', () => {
  assert.equal(detectEdition('The Hobbit Study Guide Summary').kind, 'summary');
  assert.equal(detectEdition('Great Expectations (Abridged)').kind, 'abridged');
  assert.equal(detectEdition('The Fellowship of the Ring').kind, 'unknown');
});

test('parseQuery: bare ISBN dominates', () => {
  const q = parseQuery('9780306406157');
  assert.equal(q.intent, 'isbn');
  assert.equal(q.isbn, '9780306406157');
});
