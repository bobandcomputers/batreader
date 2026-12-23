import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const FIGURE_DPI = 144;

/** Pixel bounds relative to the top left of the displayed PDF crop box. */
export interface PdfCrop { page: number; x: number; y: number; width: number; height: number }

export async function canRenderPdfCrops(): Promise<boolean> {
  return run('pdftoppm', ['-v'], { timeout: 1500, maxBuffer: 32 * 1024, windowsHide: true })
    .then(() => true, () => false);
}

async function renderCrop(source: string | Uint8Array, crop: PdfCrop): Promise<Buffer> {
  const { page, x, y, width, height } = crop;
  const task = run('pdftoppm', [
    '-q', '-cropbox', '-f', String(page), '-l', String(page), '-singlefile', '-r', String(FIGURE_DPI),
    '-x', String(x), '-y', String(y), '-W', String(width), '-H', String(height), '-png',
    typeof source === 'string' ? source : '-',
  ], { encoding: 'buffer', timeout: 8000, maxBuffer: 24 * 1024 * 1024, windowsHide: true });
  if (typeof source !== 'string') {
    // In-memory books have no saved raw.bin. The child can close stdin early on failure.
    task.child.stdin?.on('error', () => {}).end(source);
  }
  const { stdout } = await task;
  if (stdout.length < 24 || stdout.readBigUInt64BE(0) !== 0x89504e470d0a1a0an ||
      stdout.readUInt32BE(16) !== width || stdout.readUInt32BE(20) !== height) {
    throw new Error('Invalid PDF figure crop');
  }
  return stdout;
}

/** Both readers use the same PNGs. Only render a diagram when its section is read. */
export async function readPdfImage(directory: string, resource: string, crop?: PdfCrop, raw?: Uint8Array): Promise<Buffer> {
  const file = path.join(directory, resource);
  if (!crop) return readFile(file);
  try { return await readFile(file); }
  catch { /* First request for this figure. */ }
  const png = await renderCrop(raw ?? path.resolve(directory, 'raw.bin'), crop);
  // A terminal worker and a browser can request the same diagram concurrently.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, png);
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    if (raw) throw error;
  }
  return png;
}
