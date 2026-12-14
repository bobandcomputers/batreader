/** Decode only the books on the visible shelf. A large JPEG must never block input. */
import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { parentPort, workerData } from 'node:worker_threads';
import { PNG } from 'pngjs';
import type JSZip from 'jszip';

export interface CoverRequest {
  directory: string;
  books: { bookId: string; format: string }[];
  width: number;
  height: number;
}

interface Image { width: number; height: number; data: Uint8Array }
const run = promisify(execFile);

// Bound inflated data too. The file size limit on imports only covers the ZIP.
function extract(file: JSZip.JSZipObject, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = file.nodeStream();
    stream.on('data', (chunk: Buffer) => {
      limit -= chunk.length;
      if (limit < 0) {
        stream.pause();
        reject(new Error('Oversized EPUB cover data'));
      } else chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function epubImage(source: string): Promise<Image | undefined> {
  const { default: Zip } = await import('jszip');
  const zip = await Zip.loadAsync(await readFile(source));
  const container = (await extract(zip.files['META-INF/container.xml'], 65536)).toString();
  const opfPath = container.match(/full-path=["']([^"']+)["']/i)?.[1];
  if (!opfPath) return;
  const opf = (await extract(zip.files[opfPath], 1024 * 1024)).toString();
  const meta = opf.match(/<meta\b[^>]*\bname=["']cover["'][^>]*>/i)?.[0];
  const id = meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1];
  const items = opf.match(/<item\b[^>]*>/gi) ?? [];
  const item = items.find(s => /\bproperties=["'][^"']*\bcover-image\b/i.test(s))
    ?? (id && items.find(s => s.match(/\bid=["']([^"']+)["']/i)?.[1] === id));
  const href = item?.match(/\bhref=["']([^"']+)["']/i)?.[1];
  const cover = href ? path.posix.join(path.posix.dirname(opfPath), decodeURIComponent(href))
    : Object.keys(zip.files).find(name => /(?:^|\/)cover\.(?:jpe?g|png)$/i.test(name));
  if (!cover || !zip.files[cover]) return;
  const bytes = await extract(zip.files[cover], 12 * 1024 * 1024);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const { default: jpeg } = await import('jpeg-js');
    return jpeg.decode(bytes, { maxResolutionInMP: 12, maxMemoryUsageInMB: 192 });
  }
  if (bytes.length > 24 && bytes.toString('ascii', 1, 4) === 'PNG'
    && bytes.readUInt32BE(16) * bytes.readUInt32BE(20) <= 12_000_000) return PNG.sync.read(bytes);
}

/** Average each patch of the cover so small print doesn't turn into random speckles. */
function resize(image: Image, width: number, height: number): PNG {
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * image.height / height);
    const bottom = Math.max(top + 1, Math.floor((y + 1) * image.height / height));
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * image.width / width);
      const right = Math.max(left + 1, Math.floor((x + 1) * image.width / width));
      let r = 0, g = 0, b = 0;
      for (let sy = top; sy < bottom; sy++) {
        for (let sx = left; sx < right; sx++) {
          const i = (sy * image.width + sx) * 4;
          const a = image.data[i + 3] / 255;
          r += 255 + (image.data[i] - 255) * a;
          g += 255 + (image.data[i + 1] - 255) * a;
          b += 255 + (image.data[i + 2] - 255) * a;
        }
      }
      const n = (bottom - top) * (right - left);
      out.data.set([Math.round(r / n), Math.round(g / n), Math.round(b / n), 255], (y * width + x) * 4);
    }
  }
  return out;
}

async function thumbnail(dir: string, format: string): Promise<Image | undefined> {
  const source = path.join(dir, 'raw.bin');
  const cache = path.join(dir, 'cover.png');
  const raw = await stat(source);
  if (!raw.isFile() || raw.size > 80 * 1024 * 1024) return;
  try {
    const saved = await stat(cache);
    if (saved.mtimeMs >= raw.mtimeMs) return PNG.sync.read(await readFile(cache));
  } catch { /* first view, or an interrupted thumbnail write */ }
  let image: Image | undefined;
  if (format === 'pdf') {
    const { stdout } = await run('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-scale-to', '144', '-png', source],
      { encoding: 'buffer', timeout: 5000, maxBuffer: 512 * 1024, windowsHide: true });
    image = PNG.sync.read(stdout);
  } else {
    image = await epubImage(source);
  }
  if (!image) return;
  const small = resize(image, 96, 144);
  // Keep thumbnails next to raw.bin so deleting a book removes both.
  await writeFile(cache, PNG.sync.write(small)).catch(() => undefined);
  return small;
}

const { directory, books, width, height } = workerData as CoverRequest;
for (const { bookId, format } of books) {
  try {
    const image = await thumbnail(path.join(directory, bookId), format);
    if (image) parentPort!.postMessage({ bookId, data: resize(image, width, height * 2).data });
  } catch { /* unavailable tools or artwork leave the typeset cover in place */ }
}
