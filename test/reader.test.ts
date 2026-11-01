import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readEpubContent } from '../src/reader/formats/epub-reader.js';
import { layoutSection } from '../src/reader/layout.js';
import { openForReading } from '../src/reader/open.js';
import { loadProgress } from '../src/reader/persistence.js';

function makeEpub(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata><dc:title>Test Book</dc:title><dc:creator>A. Author</dc:creator></metadata><manifest>
<item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
</manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`);
  zip.file('OEBPS/chapter1.xhtml', `<html><body><h1>Chapter One</h1><p>${'Alpha words fill the page with sensible prose. '.repeat(30)}</p><p>Second paragraph of chapter one keeps going for a while longer than you expected.</p></body></html>`);
  zip.file('OEBPS/chapter2.xhtml', `<html><body><h1>Chapter Two</h1><p>${'Beta words carry the story deep into the night and beyond the seas. '.repeat(40)}</p></body></html>`);
  return zip.generateAsync({ type: 'uint8array' });
}

describe('reader core', () => {
  test('epub: order, chapters, metadata', async () => {
    const doc = await readEpubContent('test-epub', await makeEpub());
    assert.equal(doc.format, 'epub');
    assert.equal(doc.meta.title, 'Test Book');
    assert.equal(doc.meta.author, 'A. Author');
    assert.equal(doc.sections.length, 2);
    assert.equal(doc.sections[0].kind, 'chapter');
    assert.equal(doc.sections[0].title, 'Chapter One');
    assert.ok(doc.sections[0].blocks.join(' ').includes('Alpha'));
    assert.ok(doc.sections[1].blocks.join(' ').includes('Beta'));
  });

  test('layout wraps paragraphs to width; heading markers preserved', async () => {
    const doc = await readEpubContent('test-epub', await makeEpub());
    const lines = layoutSection(doc.sections[0], 40);
    assert.ok(lines.every((l) => l.length <= 44));
    assert.ok(lines.some((l) => l.startsWith('## ')));
  });

  test('openForReading: txt path', async () => {
    const txt = new TextEncoder().encode('It was a dark and stormy night.\n\nThe pirate captain sat alone. '.repeat(20));
    const out = await openForReading('t1', 'x', { rawOverride: txt });
    assert.equal(out.doc.format, 'txt');
    assert.ok(out.doc.sections.length >= 2);
  });

  test('openForReading: html path extracts prose', async () => {
    const html = `<html><head><title>H</title></head><body><h1>Chapter One</h1><p>${'Words words words. '.repeat(60)}</p></body></html>`;
    const out = await openForReading('t2', 'url.html', { rawOverride: new TextEncoder().encode(html) });
    assert.equal(out.doc.format, 'html');
    assert.equal(out.doc.meta.title, 'H');
    assert.ok(out.doc.sections[0].blocks.join(' ').includes('Words words'));
  });

  test('progress persists and restores', async () => {
    const { saveProgress } = await import('../src/reader/persistence.js');
    saveProgress({ bookId: 't-progress', format: 'txt', fingerprint: 'fp1', location: { sectionId: 's:0', sectionIdx: 2, lineOff: 5 }, updatedAt: Date.now() });
    await new Promise<void>((r) => setTimeout(r, 60)); // saveChain flush
    const rec = await loadProgress('t-progress');
    assert.equal(rec?.location.sectionIdx, 2);
    assert.equal(rec?.location.lineOff, 5);
  });
});

test('layout: hard-wrapped source lines (OCR/Gutenberg) join into flowing paragraphs', async () => {
  const { layoutSection } = await import('../src/reader/layout.js');
  const section = {
    stableId: 's-wrap', kind: 'implicit' as const,
    blocks: ['convalescence. I avoided explanation and maintained\na continual\nsilence concerning the wretch.'],
  };
  const lines = layoutSection(section, 40);
  assert.ok(lines.every((l) => !l.includes('\n')), 'no embedded source newlines may survive');
  const joined = lines.join(' ');
  assert.ok(joined.includes('maintained a continual'), 'wrapped lines must join across source breaks');
  assert.ok(lines.every((l) => l.length <= 44), 'still wraps to width');
});

