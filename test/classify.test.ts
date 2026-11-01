import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractHtml } from '../src/content/extract.js';
import { classifyPage } from '../src/verify/page-classify.js';

const FULL = `<!doctype html><html><head><title>Dracula</title></head><body>
<h1>Dracula</h1><p>${'Jonathan Harker kept his journal and traveled to the castle in the mountains of Transylvania where the count awaited. '.repeat(220)}</p>
<h2>Chapter One</h2><p>${'The castle loomed over the pass. The driver waved his hand at the driver of the coach, and they set off again at a good pace. '.repeat(220)}</p>
<nav><a href="/dracula/chapter-2">Chapter 2</a><a href="/dracula/chapter-3">Chapter 3</a><a href="/dracula/chapter-4">Chapter 4</a><a href="/dracula/chapter-5">Chapter 5</a><a href="/dracula/chapter-6">Chapter 6</a></nav>
</body></html>`;

const PURCHASE = `<!doctype html><html><head><title>The Hobbit — Buy Now</title></head><body>
<div class="product"><h1>The Hobbit</h1><p>A great book by Tolkien.</p>
<button>Add to cart</button><span>$12.99</span><a href="/buy">Buy now</a></div></body></html>`;

const PAYWALL = `<!doctype html><html><head><title>Sign in</title></head><body>
<p>Create a free account to continue reading this story.</p><p>Subscribe now to read the full chapter.</p>
<script>paywall.init()</script></body></html>`;

test('extract: chapters survive as structure, scripts/nav excluded from prose', () => {
  const x = extractHtml(FULL);
  assert.ok(x.wordCount > 800);
  assert.ok(x.headings >= 2);
  assert.ok(x.sections.some((s) => s.kind === 'chapter'));
  assert.ok(x.links.length >= 5);
});

test('classify: full text page → full_book', () => {
  const x = extractHtml(FULL);
  const c = classifyPage(x, FULL);
  assert.equal(c.kind, 'full_book');
  assert.ok(c.webReader);
});

test('classify: purchase page → RESTRICTED', () => {
  const x = extractHtml(PURCHASE);
  const c = classifyPage(x, PURCHASE);
  assert.notEqual(c.kind, 'full_book');
  assert.equal(c.evidence.some((e) => e === 'purchase_ui'), true); // setup
  assert.equal(c.gated, true);
});

test('classify: paywall page → gated', () => {
  const x = extractHtml(PAYWALL);
  const c = classifyPage(x, PAYWALL);
  assert.equal(c.gated, true);
});
