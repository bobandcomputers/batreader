import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { PNG } from 'pngjs';
import { hasPoppler, makePdfWithVectorFigure } from './pdf-figure.js';

function makePdfWithImage(width = 64, height = 64): Buffer {
  const text = 'BT\n/F1 18 Tf\n20 100 Td\n(PDF words) Tj\nET\n';
  const content = 'q\n1 0 0 1 20 20 cm\n/Im1 Do\nQ\n';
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
  return Buffer.concat([pdf, Buffer.from(tail)]);
}

test('browser lookup responds locally first, then enriches English and Persian separately', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-web-lookup-'));
  const previous = { state: process.env.BATREADER_STATE, cache: process.env.BATREADER_CACHE };
  process.env.BATREADER_STATE = path.join(home, 'state');
  process.env.BATREADER_CACHE = path.join(home, 'cache');
  const originalFetch = globalThis.fetch;
  let remoteCalls: string[] = [];
  let app: Awaited<ReturnType<typeof import('../src/web/server.js').startWebServer>> | undefined;
  try {
    const [{ importLocalBook }, { openForReading }, { savePrefs }, server] = await Promise.all([
      import('../src/reader/import.js'), import('../src/reader/open.js'), import('../src/reader/prefs.js'), import('../src/web/server.js'),
    ]);
    const file = path.join(home, 'Dictionary fixture.txt');
    await writeFile(file, 'The light from the window crossed the quiet room.');
    const imported = await importLocalBook(file);
    const bookId = imported.imported[0]!.bookId;
    const opened = await openForReading(bookId, file);
    const sectionIdx = 0;
    const block = opened.doc.sections[sectionIdx]!.blocks.findIndex(value => value.includes('light'));
    assert.notEqual(block, -1);
    const offset = opened.doc.sections[sectionIdx]!.blocks[block]!.indexOf('light');
    await savePrefs({ farsi: true });
    app = await server.startWebServer({ port: 0 });
    const paired = await originalFetch(`${app.url}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: app.pairingCode }),
    });
    assert.equal(paired.status, 200);
    const cookie = paired.headers.get('set-cookie')!.split(';')[0]!;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      remoteCalls.push(url);
      if (url.includes('en.wiktionary.org')) return Promise.resolve(new Response(JSON.stringify({ en: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A clear online definition.' }] }] }), { status: 200 }));
      if (url.includes('abadis.ir')) return Promise.resolve(new Response('temporarily unavailable', { status: 503 }));
      if (url.includes('datamuse')) return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
      return Promise.resolve(new Response('blocked', { status: 403 }));
    }) as typeof fetch;

    const start = Date.now();
    const localResponse = await originalFetch(`${app.url}/api/books/${bookId}/lookup`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sectionIdx, block, offset }),
    });
    const local = await localResponse.json() as { result: { entry: { sources: string[] } | null }; pendingOnline: boolean; farsiPending: boolean };
    assert.ok(Date.now() - start < 500, 'initial lookup should not wait for a network response');
    assert.deepEqual(local.result.entry?.sources, ['seed']);
    assert.equal(local.pendingOnline, true);
    assert.equal(local.farsiPending, true);
    assert.equal(remoteCalls.length, 0, 'the local response starts no remote request');

    const onlineResponse = await originalFetch(`${app.url}/api/books/${bookId}/lookup-online`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sectionIdx, block, offset }),
    });
    const online = await onlineResponse.json() as { result: { entry: { senses: Array<{ definition: string }> } | null } };
    assert.equal(online.result.entry?.senses[0]?.definition, 'A clear online definition.');
    assert.ok(remoteCalls.some(url => url.includes('en.wiktionary.org')));

    const farsiResponse = await originalFetch(`${app.url}/api/books/${bookId}/farsi`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sectionIdx, block, offset }),
    });
    assert.deepEqual(await farsiResponse.json(), { farsi: null });
    assert.ok(remoteCalls.some(url => url.includes('abadis.ir')));
  } finally {
    globalThis.fetch = originalFetch;
    await app?.close();
    if (previous.state === undefined) delete process.env.BATREADER_STATE; else process.env.BATREADER_STATE = previous.state;
    if (previous.cache === undefined) delete process.env.BATREADER_CACHE; else process.env.BATREADER_CACHE = previous.cache;
    await rm(home, { recursive: true, force: true });
  }
});

test('browser serves EPUB figures through an authorized media endpoint', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-web-media-'));
  const previous = { state: process.env.BATREADER_STATE, cache: process.env.BATREADER_CACHE };
  process.env.BATREADER_STATE = path.join(home, 'state');
  process.env.BATREADER_CACHE = path.join(home, 'cache');
  let app: Awaited<ReturnType<typeof import('../src/web/server.js').startWebServer>> | undefined;
  try {
    const [{ importLocalBook }, server] = await Promise.all([import('../src/reader/import.js'), import('../src/web/server.js')]);
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip');
    zip.file('META-INF/container.xml', '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>');
    zip.file('OEBPS/book.opf', `<package><metadata><dc:title>Images</dc:title></metadata><manifest>
      <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
      <item id="figure" href="images/figure.png" media-type="image/png"/>
    </manifest><spine><itemref idref="chapter"/></spine></package>`);
    const png = PNG.sync.write(Object.assign(new PNG({ width: 2, height: 2 }), { data: Buffer.from([
      12, 34, 56, 255, 78, 90, 12, 255, 34, 56, 78, 255, 90, 12, 34, 255,
    ]) }));
    zip.file('OEBPS/images/figure.png', png);
    zip.file('OEBPS/chapter.xhtml', '<html><body><p>Before.</p><figure><img src="images/figure.png" alt="A figure"/><figcaption>Figure caption</figcaption></figure><p>After.</p></body></html>');
    const file = path.join(home, 'images.epub');
    await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }));
    const imported = await importLocalBook(file);
    const bookId = imported.imported[0]!.bookId;
    app = await server.startWebServer({ port: 0 });
    const paired = await fetch(`${app.url}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: app.pairingCode }),
    });
    const cookie = paired.headers.get('set-cookie')!.split(';')[0]!;
    const unauthorized = await fetch(`${app.url}/api/books/${bookId}/media/does-not-exist`);
    assert.equal(unauthorized.status, 401);

    const bookResponse = await fetch(`${app.url}/api/books/${bookId}`, { headers: { cookie } });
    assert.equal(bookResponse.status, 200);
    const book = await bookResponse.json() as { doc: { sections: Array<{ images?: Array<Record<string, unknown>> }> } };
    const image = book.doc.sections[0]!.images![0]!;
    assert.equal(image.alt, 'A figure');
    assert.equal(image.caption, 'Figure caption');
    assert.equal('resource' in image, false);

    const media = await fetch(`${app.url}/api/books/${bookId}/media/${image.id}`, { headers: { cookie } });
    assert.equal(media.status, 200);
    assert.equal(media.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), png);
  } finally {
    await app?.close();
    if (previous.state === undefined) delete process.env.BATREADER_STATE; else process.env.BATREADER_STATE = previous.state;
    if (previous.cache === undefined) delete process.env.BATREADER_CACHE; else process.env.BATREADER_CACHE = previous.cache;
    await rm(home, { recursive: true, force: true });
  }
});

test('browser keeps PDF body text and embedded images as separate resources', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-web-pdf-media-'));
  const previous = { state: process.env.BATREADER_STATE, cache: process.env.BATREADER_CACHE };
  process.env.BATREADER_STATE = path.join(home, 'state');
  process.env.BATREADER_CACHE = path.join(home, 'cache');
  let app: Awaited<ReturnType<typeof import('../src/web/server.js').startWebServer>> | undefined;
  try {
    const [{ importLocalBook }, server] = await Promise.all([import('../src/reader/import.js'), import('../src/web/server.js')]);
    const file = path.join(home, 'images.pdf');
    await writeFile(file, makePdfWithImage());
    const bookId = (await importLocalBook(file)).imported[0]!.bookId;
    app = await server.startWebServer({ port: 0 });
    const paired = await fetch(`${app.url}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: app.pairingCode }),
    });
    const cookie = paired.headers.get('set-cookie')!.split(';')[0]!;
    const response = await fetch(`${app.url}/api/books/${bookId}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const payload = await response.json() as { doc: { sections: Array<{ blocks: string[]; images?: Array<{ id: string; mediaType: string; resource?: string }> }> } };
    const section = payload.doc.sections[0]!;
    assert.deepEqual(section.blocks, ['PDF words']);
    assert.equal(section.images?.length, 1);
    assert.equal(section.images![0]!.mediaType, 'image/png');
    assert.equal(section.images![0]!.width, 64);
    assert.equal('resource' in section.images![0]!, false);
    const media = await fetch(`${app.url}/api/books/${bookId}/media/${section.images![0]!.id}`, { headers: { cookie } });
    assert.equal(media.status, 200);
    assert.equal(media.headers.get('content-type'), 'image/png');
    assert.ok((await media.arrayBuffer()).byteLength > 0);
  } finally {
    await app?.close();
    if (previous.state === undefined) delete process.env.BATREADER_STATE; else process.env.BATREADER_STATE = previous.state;
    if (previous.cache === undefined) delete process.env.BATREADER_CACHE; else process.env.BATREADER_CACHE = previous.cache;
    await rm(home, { recursive: true, force: true });
  }
});

test('browser serves captioned PDF vector figures separately from body text', async t => {
  if (!await hasPoppler()) return t.skip('Poppler pdftoppm is unavailable');
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-web-pdf-vector-'));
  const previous = { state: process.env.BATREADER_STATE, cache: process.env.BATREADER_CACHE };
  process.env.BATREADER_STATE = path.join(home, 'state');
  process.env.BATREADER_CACHE = path.join(home, 'cache');
  let app: Awaited<ReturnType<typeof import('../src/web/server.js').startWebServer>> | undefined;
  try {
    const [{ importLocalBook }, server] = await Promise.all([import('../src/reader/import.js'), import('../src/web/server.js')]);
    const file = path.join(home, 'vector.pdf');
    await writeFile(file, makePdfWithVectorFigure());
    const bookId = (await importLocalBook(file)).imported[0]!.bookId;
    app = await server.startWebServer({ port: 0 });
    const paired = await fetch(`${app.url}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: app.pairingCode }),
    });
    const cookie = paired.headers.get('set-cookie')!.split(';')[0]!;
    const response = await fetch(`${app.url}/api/books/${bookId}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const payload = await response.json() as { doc: { sections: Array<{ blocks: string[]; images?: Array<{ id: string; alt: string; width: number; height: number }> }> } };
    const section = payload.doc.sections[0]!;
    assert.deepEqual(section.blocks, ['Body words\nFigure 1.1 Vector network']);
    assert.equal(section.images?.length, 1);
    const image = section.images![0]!;
    assert.equal(image.alt, 'Figure 1.1 Vector network');
    assert.equal('resource' in image || 'crop' in image, false);
    assert.equal(image.width, 320);
    assert.equal(image.height, 200);
    const dir = path.join(home, 'cache', 'content', bookId);
    const url = `${app.url}/api/books/${bookId}/media/${image.id}`;
    assert.equal((await fetch(url)).status, 401);
    assert.deepEqual(await readdir(path.join(dir, 'pdf-images')), [], 'opening a book does not render every diagram');
    const media = await fetch(url, { headers: { cookie } });
    assert.equal(media.status, 200);
    assert.equal(media.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await media.arrayBuffer());
    assert.ok(bytes.length > 100);
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(bytes.readUInt32BE(16), image.width);
    assert.equal(bytes.readUInt32BE(20), image.height);
    assert.deepEqual(await readdir(path.join(dir, 'pdf-images')), [`${image.id}.png`]);
    await rm(path.join(dir, 'raw.bin'));
    const cached = await fetch(url, { headers: { cookie } });
    assert.deepEqual(Buffer.from(await cached.arrayBuffer()), bytes);
  } finally {
    await app?.close();
    if (previous.state === undefined) delete process.env.BATREADER_STATE; else process.env.BATREADER_STATE = previous.state;
    if (previous.cache === undefined) delete process.env.BATREADER_CACHE; else process.env.BATREADER_CACHE = previous.cache;
    await rm(home, { recursive: true, force: true });
  }
});
