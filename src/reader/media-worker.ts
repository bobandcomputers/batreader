import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { parentPort, workerData } from 'node:worker_threads';
import JSZip from 'jszip';
import { PNG } from 'pngjs';

const run = promisify(execFile);
interface Image { width: number; height: number; data: Uint8Array }
interface MediaRequest {
  directory: string;
  bookId: string;
  width: number;
  images: Array<{ id: string; resource?: string; page?: number; mediaType: string; rows: number }>;
}

async function bounded(file: JSZip.JSZipObject, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const stream = file.nodeStream();
    const chunks: Buffer[] = [];
    let size = 0;
    let finished = false;
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        finished = true;
        (stream as unknown as { destroy(): void }).destroy();
        reject(new Error('Book image exceeds the terminal image limit'));
      } else chunks.push(chunk);
    });
    stream.on('error', error => { if (!finished) reject(error); });
    stream.on('end', () => { if (!finished) resolve(Buffer.concat(chunks)); });
  });
}

async function pdfPage(source: string, page: number): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), 'batreader-page-'));
  const prefix = path.join(dir, 'page');
  try {
    await run('pdftoppm', ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '1200', '-png', source, prefix],
      { timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true });
    return await readFile(`${prefix}.png`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function decode(request: MediaRequest, image: MediaRequest['images'][number], zip: JSZip | undefined): Promise<Image | undefined> {
  let bytes: Buffer;
  if (image.resource) {
    const file = zip?.files[image.resource];
    if (!file || file.dir) return;
    bytes = await bounded(file, 24 * 1024 * 1024);
  } else if (image.page) {
    bytes = await pdfPage(path.join(request.directory, request.bookId, 'raw.bin'), image.page);
  } else return;

  if (bytes.length > 24 && bytes.toString('ascii', 1, 4) === 'PNG') {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width * height > 12_000_000) return;
    return PNG.sync.read(bytes);
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const { default: jpeg } = await import('jpeg-js');
    const decoded = jpeg.decode(bytes, { maxResolutionInMP: 12, maxMemoryUsageInMB: 128 });
    return { width: decoded.width, height: decoded.height, data: decoded.data };
  }
}

function fit(image: Image, width: number, rows: number): Uint8Array {
  const height = rows * 2;
  const data = new Uint8Array(width * height * 4);
  data.fill(255);
  const scale = Math.min(width / image.width, height / image.height);
  const drawWidth = Math.max(1, Math.round(image.width * scale));
  const drawHeight = Math.max(1, Math.round(image.height * scale));
  const left = Math.floor((width - drawWidth) / 2);
  const top = Math.floor((height - drawHeight) / 2);
  for (let y = 0; y < drawHeight; y++) {
    const sourceY = Math.min(image.height - 1, Math.floor(y * image.height / drawHeight));
    for (let x = 0; x < drawWidth; x++) {
      const sourceX = Math.min(image.width - 1, Math.floor(x * image.width / drawWidth));
      const from = (sourceY * image.width + sourceX) * 4;
      const to = ((top + y) * width + left + x) * 4;
      const alpha = (image.data[from + 3] ?? 255) / 255;
      data[to] = Math.round(255 + (image.data[from]! - 255) * alpha);
      data[to + 1] = Math.round(255 + (image.data[from + 1]! - 255) * alpha);
      data[to + 2] = Math.round(255 + (image.data[from + 2]! - 255) * alpha);
      data[to + 3] = 255;
    }
  }
  return data;
}

const request = workerData as MediaRequest;
let zip: JSZip | undefined;
if (request.images.some(image => image.resource)) {
  try { zip = await JSZip.loadAsync(await readFile(path.join(request.directory, request.bookId, 'raw.bin'))); }
  catch { /* the text fallback remains available when the saved archive is missing */ }
}
for (const image of request.images) {
  try {
    const decoded = await decode(request, image, zip);
    if (decoded) parentPort?.postMessage({ id: image.id, width: request.width, height: image.rows * 2, data: fit(decoded, request.width, image.rows) });
  } catch { /* unsupported codecs and missing PDF renderers fall back to alt text */ }
}
