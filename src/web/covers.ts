import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { cacheDir } from '../paths.js';

const run = promisify(execFile);

function extract(file: JSZip.JSZipObject | undefined, limit: number): Promise<Buffer> {
  if (!file) throw new Error('Missing cover resource');
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = file.nodeStream();
    stream.on('data', (chunk: Buffer) => {
      limit -= chunk.length;
      if (limit < 0) { stream.pause(); reject(new Error('Cover resource too large')); }
      else chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

export async function bookCover(bookId: string, format: string): Promise<{ bytes: Buffer; type: string } | undefined> {
  const dir = path.join(cacheDir(), 'content', bookId);
  try {
    try { return { bytes: await readFile(path.join(dir, 'cover.png')), type: 'image/png' }; }
    catch { /* A browser-only library may not have terminal thumbnails yet. */ }
    if (format === 'pdf') {
      const { stdout } = await run('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-scale-to', '400', '-png', path.join(dir, 'raw.bin')],
        { encoding: 'buffer', timeout: 5_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
      return { bytes: stdout, type: 'image/png' };
    }
    if (format !== 'epub') return;
    const zip = await JSZip.loadAsync(await readFile(path.join(dir, 'raw.bin')));
    const container = (await extract(zip.files['META-INF/container.xml'], 64 * 1024)).toString();
    const opfPath = container.match(/full-path=["']([^"']+)["']/i)?.[1];
    if (!opfPath) return;
    const opf = (await extract(zip.files[opfPath], 1024 * 1024)).toString();
    const meta = opf.match(/<meta\b[^>]*\bname=["']cover["'][^>]*>/i)?.[0];
    const id = meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1];
    const item = (opf.match(/<item\b[^>]*>/gi) ?? []).find(item => /\bproperties=["'][^"']*\bcover-image\b/i.test(item) || (id && item.match(/\bid=["']([^"']+)["']/i)?.[1] === id));
    const href = item?.match(/\bhref=["']([^"']+)["']/i)?.[1];
    const name = href ? path.posix.join(path.posix.dirname(opfPath), decodeURIComponent(href)) : Object.keys(zip.files).find(n => /(?:^|\/)cover\.(?:jpe?g|png)$/i.test(n));
    if (!name) return;
    const bytes = await extract(zip.files[name], 6 * 1024 * 1024);
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { bytes, type: 'image/jpeg' };
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { bytes, type: 'image/png' };
  } catch { return; }
}
