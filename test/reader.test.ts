import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { readEpubContent } from '../src/reader/formats/epub-reader.js';
import { imageLayoutId, layoutSection, wrapText } from '../src/reader/layout.js';
import { openForReading } from '../src/reader/open.js';
import { lineForAnchor } from '../src/reader/position.js';
import { loadProgress } from '../src/reader/persistence.js';
import { visualWidth } from '../src/util/text.js';
import { pdfPages } from '../src/verify/pdf.js';
import { detectPdfHeadingSpans, type PdfTextLine } from '../src/verify/pdf-headings.js';
import { hasPoppler, makePdfWithStyledHeading, makePdfWithVectorFigure } from './pdf-figure.js';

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

function makePdf(): Uint8Array {
  const stream = 'BT\n/F1 18 Tf\n20 100 Td\n(PDF words) Tj\nET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

function makePdfWithImage(width = 64, height = 64): Uint8Array {
  const text = 'BT\n/F1 18 Tf\n20 100 Td\n(PDF words) Tj\nET\n';
  const content = `q\n1 0 0 1 20 20 cm\n/Im1 Do\nQ\n`;
  const image = deflateSync(Buffer.alloc(width * height * 3, 255));
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> /Contents 4 0 R >>'),
    Buffer.from(`<< /Length ${Buffer.byteLength(text + content)} >>\nstream\n${text}${content}endstream`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`), image, Buffer.from('\nendstream')]),
  ];
  let pdf = Buffer.from('%PDF-1.4\n');
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${i + 1} 0 obj\n`), objects[i]!, Buffer.from('\nendobj\n')]);
  }
  const xref = pdf.length;
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) tail += `${String(offset).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.concat([pdf, Buffer.from(tail)]));
}

function makePdfWithJpeg(): Uint8Array {
  const text = 'BT\n/F1 18 Tf\n20 100 Td\n(JPEG words) Tj\nET\n';
  const content = 'q\n1 0 0 1 20 20 cm\n/Im1 Do\nQ\n';
  const jpegBytes = jpeg.encode({ data: Buffer.alloc(64 * 64 * 4, 255), width: 64, height: 64 }, 90).data;
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> /Contents 4 0 R >>'),
    Buffer.from(`<< /Length ${Buffer.byteLength(text + content)} >>\nstream\n${text}${content}endstream`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`), jpegBytes, Buffer.from('\nendstream')]),
  ];
  let pdf = Buffer.from('%PDF-1.4\n');
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${i + 1} 0 obj\n`), objects[i]!, Buffer.from('\nendobj\n')]);
  }
  const xref = pdf.length;
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) tail += `${String(offset).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.concat([pdf, Buffer.from(tail)]));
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
    assert.equal(doc.sections[0].blocks.some(block => block.includes('Chapter One')), false);
    assert.ok(doc.sections[0].blocks.join(' ').includes('Alpha'));
    assert.ok(doc.sections[1].blocks.join(' ').includes('Beta'));
  });

test('EPUB keeps illustrated pages and shows a split chapter heading once, with its own contents label', async () => {
    const zip = await JSZip.loadAsync(await makeEpub());
    const head = '<head><title>Test Book</title><style>p { color: black; }</style></head>';
    zip.file('OEBPS/nav.xhtml', `<nav epub:type="toc"><a href="chapter1.xhtml">Cover</a>
      <a href="chapter2.xhtml">5 The Waves</a></nav>`);
    zip.file('OEBPS/chapter1.xhtml', `<html>${head}<body><img alt="A lighthouse at dusk"/></body></html>`);
    zip.file('OEBPS/chapter2.xhtml', `<html>${head}<body><h1><span>CHAPTER <b>5</b></span></h1>
      <p>The <i>Waves</i></p><p>The boat arrived.</p><h2><span>Evening</span></h2></body></html>`);
    const doc = await readEpubContent('split', await zip.generateAsync({ type: 'uint8array' }));
    assert.deepEqual(doc.sections[0].blocks, ['A lighthouse at dusk']);
    assert.deepEqual(doc.toc, [{ title: 'Cover', sectionIdx: 0 }, { title: '5 The Waves', sectionIdx: 1 }]);
    assert.deepEqual(layoutSection(doc.sections[1], 40), ['## CHAPTER 5', '## The Waves', '', 'The boat arrived.', '', '## Evening', '']);
  });

  test('EPUB chapters follow a nested navigation file and exclude the print page list', async () => {
    const zip = await JSZip.loadAsync(await makeEpub());
    const opf = await zip.file('OEBPS/content.opf')!.async('string');
    zip.file('OEBPS/content.opf', opf.replace('</manifest>',
      '<item id="contents" href="front/map.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>'));
    zip.file('OEBPS/front/map.xhtml', `<nav epub:type="toc">
      <a class="part" href="../chapter1.xhtml#top"><span>Land &amp; Sea</span></a>
      <a href="../chapter2.xhtml">The Crossing</a></nav>
      <nav epub:type="page-list"><a href="../chapter1.xhtml#p1">1</a></nav>`);
    const doc = await readEpubContent('navigation', await zip.generateAsync({ type: 'uint8array' }));
    assert.deepEqual(doc.toc, [{ sectionIdx: 0, title: 'Land & Sea' }, { sectionIdx: 1, title: 'The Crossing' }]);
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

  test('PDF heading detection allows a normal body line step after a heading', () => {
    const lines: PdfTextLine[] = [
      { text: 'Body paragraph before the heading.', y: 200, start: 0, end: 34, size: 10, bold: false },
      { text: 'The previous paragraph continues here.', y: 182, start: 35, end: 73, size: 10, bold: false },
      { text: '1.2.1 Access Networks', y: 150, start: 74, end: 95, size: 13, bold: false },
      { text: 'The paragraph after the heading begins here.', y: 132, start: 96, end: 140, size: 10, bold: false },
    ];
    assert.deepEqual(detectPdfHeadingSpans(lines), [{ start: 74, end: 95 }]);
  });

  test('a progress read waits for the just-queued save', async (ctx) => {
    const state = await mkdtemp(path.join(tmpdir(), 'batreader-progress-'));
    const prev = process.env.BATREADER_STATE;
    process.env.BATREADER_STATE = state;
    ctx.after(async () => {
      if (prev === undefined) delete process.env.BATREADER_STATE;
      else process.env.BATREADER_STATE = prev;
      await rm(state, { recursive: true, force: true });
    });
    const { saveProgress } = await import('../src/reader/persistence.js');
    saveProgress({ bookId: 't-progress', format: 'txt', fingerprint: 'fp1', location: { sectionId: 's:0', sectionIdx: 2, lineOff: 5 }, updatedAt: Date.now() });
    const rec = await loadProgress('t-progress');
    assert.equal(rec?.location.sectionIdx, 2);
    assert.equal(rec?.location.lineOff, 5);
  });
});

test('EPUB inline figures keep their reading order, caption, alt text, dimensions, and a non-public asset path', async () => {
  const zip = await JSZip.loadAsync(await makeEpub());
  const opf = await zip.file('OEBPS/content.opf')!.async('string');
  zip.file('OEBPS/content.opf', opf.replace('</manifest>', '<item id="chart" href="images/chart.png" media-type="image/png"/></manifest>'));
  zip.file('OEBPS/images/chart.png', PNG.sync.write(Object.assign(new PNG({ width: 4, height: 3 }), { data: Buffer.alloc(4 * 3 * 4, 255) })));
  zip.file('OEBPS/chapter1.xhtml', `<html><body><h1>Chapter One</h1>
    <p>Before the figure.</p><figure><img src="images/chart.png" alt="A chart of rising values" width="400" height="300"/><figcaption>Figure 1. Values by year</figcaption></figure>
    <p>After the figure.</p><figure><img src="https://example.invalid/remote.png" alt="Remote figure description"/><figcaption>Remote figure caption</figcaption></figure></body></html>`);

  const doc = await readEpubContent('with-image', await zip.generateAsync({ type: 'uint8array' }));
  const section = doc.sections[0]!;
  assert.deepEqual(section.blocks, ['Before the figure.', 'After the figure.', 'Remote figure description', 'Remote figure caption']);
  assert.equal(section.images?.length, 1);
  const image = section.images![0]!;
  assert.equal(image.afterBlock, 1);
  assert.equal(image.alt, 'A chart of rising values');
  assert.equal(image.caption, 'Figure 1. Values by year');
  assert.equal(image.width, 400);
  assert.equal(image.height, 300);
  assert.equal(image.resource, 'OEBPS/images/chart.png');
  assert.match(image.id, /^[a-f\d]{32}$/);
  const lines = layoutSection(section, 40);
  const imageAt = lines.findIndex(line => imageLayoutId(line)?.id === image.id);
  assert.ok(imageAt > lines.findIndex(line => line.includes('Before the figure.')));
  assert.ok(imageAt < lines.findIndex(line => line.includes('After the figure.')));
  assert.ok(lineForAnchor(section, 40, { block: 1, offset: 0 }) > imageAt, 'saved text positions after the figure remain after it on re-open');
});

test('PDF sections keep body text as text and extract embedded images separately', async () => {
  const { doc } = await openForReading('pdf-images', 'fixture.pdf', { rawOverride: makePdf() });
  assert.equal(doc.sections.length, 1);
  assert.deepEqual(doc.sections[0]!.blocks, ['PDF words']);
  assert.deepEqual(doc.sections[0]!.images, []);

  const withImage = await openForReading('pdf-embedded-image', 'fixture.pdf', { rawOverride: makePdfWithImage() });
  const id = `pdf-1-image-0-${withImage.fingerprint}`;
  assert.deepEqual(withImage.doc.sections[0]!.blocks, ['PDF words']);
  assert.equal(withImage.doc.sections[0]!.images?.length, 1);
  assert.deepEqual(withImage.doc.sections[0]!.images?.[0], {
    id, alt: 'Illustration on page 1', afterBlock: 1,
    width: 64, height: 64, mediaType: 'image/png', resource: `pdf-images/${id}.png`, page: 1,
  });

  const withTinyImage = await openForReading('pdf-tiny-raster', 'fixture.pdf', { rawOverride: makePdfWithImage(1, 1) });
  assert.deepEqual(withTinyImage.doc.sections[0]!.blocks, ['PDF words']);
  assert.deepEqual(withTinyImage.doc.sections[0]!.images, []);

  const withJpeg = await openForReading('pdf-embedded-jpeg', 'fixture.pdf', { rawOverride: makePdfWithJpeg() });
  assert.deepEqual(withJpeg.doc.sections[0]!.blocks, ['JPEG words']);
  assert.equal(withJpeg.doc.sections[0]!.images?.length, 1);
  assert.equal(withJpeg.doc.sections[0]!.images?.[0]?.mediaType, 'image/png');
  assert.equal(withJpeg.doc.sections[0]!.images?.[0]?.width, 64);
});

test('PDF headings use font size without promoting ordinary figure text', async () => {
  const { doc } = await openForReading('pdf-styled-heading', 'fixture.pdf', { rawOverride: makePdfWithStyledHeading() });
  assert.deepEqual(doc.sections[0]!.blocks, [
    'The network carries packets between connected hosts.\nRouters inspect addresses before forwarding each packet.',
    '## Network Layer',
    'This layer provides logical addressing across multiple links.\nIt also selects routes through the network.',
  ]);
});

test('PDF vector figures are cropped into separate image assets while captions remain text', async t => {
  if (!await hasPoppler()) return t.skip('Poppler pdftoppm is unavailable');
  const previous = process.env.BATREADER_CACHE;
  const cache = await mkdtemp(path.join(tmpdir(), 'batreader-pdf-figure-'));
  process.env.BATREADER_CACHE = cache;
  t.after(async () => {
    if (previous === undefined) delete process.env.BATREADER_CACHE; else process.env.BATREADER_CACHE = previous;
    await rm(cache, { recursive: true, force: true });
  });
  const { doc } = await openForReading('pdf-vector-figure', 'fixture.pdf', { rawOverride: makePdfWithVectorFigure() });
  const section = doc.sections[0]!;
  assert.deepEqual(section.blocks, ['Body words\nFigure 1.1 Vector network']);
  assert.equal(section.images?.length, 1);
  const image = section.images![0]!;
  assert.equal(image.alt, 'Figure 1.1 Vector network');
  assert.equal(image.afterBlock, 1);
  assert.deepEqual(image.crop, { page: 1, x: 40, y: 100, width: 320, height: 200 });
});

test('PDF ordinary rectangles, missing captions and page-wide clips do not produce figures', async () => {
  for (const options of [
    { clip: '20 50 160 100 re S' }, { caption: 'See Figure 1.1' }, { clip: '0 0 200 200 re W n' },
    { drawingText: 'BT /F1 7 Tf 25 100 Td (This bit of body text is in a box here.) Tj 0 -9 Td (And it has a second line of text as well.) Tj ET' },
  ]) {
    const pdf = await pdfPages(makePdfWithVectorFigure(options));
    assert.deepEqual(pdf.images[0], []);
  }
});

test('PDF diagram geometry follows transforms, crop box, rotation and negative rectangle sizes', async t => {
  if (!await hasPoppler()) return t.skip('Poppler pdftoppm is unavailable');
  const pdf = await pdfPages(makePdfWithVectorFigure({
    clip: '1 0 0 1 20 50 cm 160 100 -160 -100 re W* n', page: '/CropBox [10 20 190 190] /Rotate 90', caption: 'Fig. 7: Network',
  }));
  assert.deepEqual(pdf.images[0], [{ alt: 'Fig. 7: Network', crop: { page: 1, x: 60, y: 20, width: 200, height: 320 } }]);
});

test('PDF diagram includes its raster pieces and keeps a separate photo on the same page', async t => {
  if (!await hasPoppler()) return t.skip('Poppler pdftoppm is unavailable');
  const pdf = await pdfPages(makePdfWithVectorFigure({ mixed: true }));
  const images = pdf.images[0]!;
  assert.deepEqual(images.map(image => 'crop' in image ? image.alt : image.width), ['Figure 1.1 Vector network', 32]);
});

test('PDF without Poppler keeps selectable text and all embedded images', async t => {
  const previous = process.env.PATH;
  process.env.PATH = '';
  t.after(() => { if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous; });
  const pdf = await pdfPages(makePdfWithVectorFigure({ mixed: true }));
  assert.equal(pdf.pages[0], 'Body words\nFigure 1.1 Vector network');
  assert.deepEqual(pdf.images[0]!.map(image => 'data' in image && image.width), [32, 32]);
  assert.equal(pdf.missingRenderer, true);
});

test('opening another book at the same width cannot reuse the previous book’s page', () => {
  const page = { stableId: 's:0:p1', kind: 'implicit' as const };
  const first = { ...page, blocks: ['First book'] };
  const second = { ...page, blocks: ['Second book'] };
  assert.equal(layoutSection(first, 48)[0], 'First book');
  assert.equal(layoutSection(second, 48)[0], 'Second book');
});

test('long headings and unbroken words stay inside a narrow reading frame', () => {
  const title = 'A walk around the world 世界旅行';
  const body = `See ${'ａｂｃ'.repeat(7)}`;
  const lines = layoutSection({ stableId: 'title', title, blocks: [body], kind: 'chapter' }, 15);
  const headings = lines.filter(line => line.startsWith('## ')).map(line => line.slice(3));
  assert.equal(headings.join('').replace(/ /g, ''), title.replace(/ /g, ''));
  assert.ok(lines.every(line => visualWidth(line.replace(/^## /, '')) <= 15));
  assert.equal(lines.filter(line => !line.startsWith('## ')).join('').replace(/ /g, ''), body.replace(/ /g, ''));
});

test('line breaks keep quotes, brackets and sentence endings with their words', () => {
  assert.deepEqual(wrapText('Water sparkled along the coast at noon.', 38), ['Water sparkled along the coast at', 'noon.']);
  assert.deepEqual(wrapText('She said “yes!”', 10), ['She said', '“yes!”']);
  assert.deepEqual(wrapText('At (sea).', 7), ['At', '(sea).']);
  assert.deepEqual(wrapText('Look 世界。', 9), ['Look', '世界。']);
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
