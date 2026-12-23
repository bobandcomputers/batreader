import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import JSZip from 'jszip';
import { PNG } from 'pngjs';
import { terminalImageRows } from '../src/ui/terminal-image.js';
import { pdfPages } from '../src/verify/pdf.js';
import { hasPoppler, makePdfWithVectorFigure } from './pdf-figure.js';

test('terminal media worker decodes EPUB PNGs off the reader thread into a bounded frame', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-image-worker-'));
  const bookId = 'image-fixture';
  const directory = path.join(home, bookId);
  await mkdir(directory, { recursive: true });
  const zip = new JSZip();
  zip.file('images/figure.png', PNG.sync.write(Object.assign(new PNG({ width: 8, height: 6 }), { data: Buffer.alloc(8 * 6 * 4, 255) })));
  await writeFile(path.join(directory, 'raw.bin'), await zip.generateAsync({ type: 'nodebuffer' }));
  const worker = new Worker(new URL('../src/reader/media-worker.ts', import.meta.url), {
    workerData: { directory: home, bookId, width: 8, images: [{ id: 'figure', resource: 'images/figure.png', mediaType: 'image/png', rows: 4 }] },
  });
  t.after(async () => { await worker.terminate(); await rm(home, { recursive: true, force: true }); });

  const result = await imageResult(worker);
  assert.equal(result.id, 'figure');
  assert.equal(result.width, 8);
  assert.equal(result.height, 8);
  assert.equal(result.data.length, 8 * 8 * 4);
  const lines = terminalImageRows(result.data, result.width, result.height);
  assert.equal(lines.length, 4);
  assert.ok(lines.every(line => line.length > 0));
});

test('terminal media worker renders a PDF diagram on demand from the saved book', async t => {
  if (!await hasPoppler()) return t.skip('Poppler pdftoppm is unavailable');
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-pdf-worker-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bookId = 'pdf-fixture';
  const dir = path.join(home, bookId);
  const resource = 'pdf-images/figure.png';
  const pdf = makePdfWithVectorFigure({ page: '/CropBox [10 20 190 190] /Rotate 90' });
  const [figure] = (await pdfPages(pdf)).images[0]!;
  assert.ok(figure && 'crop' in figure);
  await mkdir(path.join(dir, 'pdf-images'), { recursive: true });
  await writeFile(path.join(dir, 'raw.bin'), pdf);
  const worker = new Worker(new URL('../src/reader/media-worker.ts', import.meta.url), {
    workerData: { directory: home, bookId, width: 16, images: [{ id: 'figure', resource, crop: figure.crop, mediaType: 'image/png', rows: 8 }] },
  });
  try {
    const result = await imageResult(worker);
    assert.equal(result.data.length, 16 * 16 * 4);
    const bytes = await readFile(path.join(dir, resource));
    assert.equal(bytes.readUInt32BE(16), 200);
    assert.equal(bytes.readUInt32BE(20), 320);
  } finally {
    await worker.terminate();
  }
});

function imageResult(worker: Worker): Promise<{ id: string; width: number; height: number; data: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Image worker timed out')), 5_000);
    worker.once('message', value => { clearTimeout(timer); resolve(value); });
    worker.once('error', error => { clearTimeout(timer); reject(error); });
    worker.once('exit', () => { clearTimeout(timer); reject(new Error('Image worker exited without an image')); });
  });
}
