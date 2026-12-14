/**
 * Opt-in OCR for scanned PDFs — never runs automatically. Shells out to
 * ocrmypdf when present (tesseract underneath); a missing engine degrades
 * to an actionable hint instead of a dependency. Bounded: page cap, timeout,
 * safe temp dir with cleanup, guarded re-fetch only when the cache missed.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { guardedFetch } from '../../content/fetch.js';
import { cacheDir, ensureDir } from '../../paths.js';

const run = promisify(execFile);

export interface OcrOpts { lang: string; maxPages: number; timeoutMs: number }
export const DEFAULT_OCR: OcrOpts = { lang: 'eng', maxPages: 60, timeoutMs: 600_000 };

export function buildOcrArgs(input: string, output: string, o: OcrOpts): string[] {
  return [
    '--skip-text',              // pages that already carry text are left alone
    '--output-type', 'pdf',
    '--optimize', '0',
    '--language', o.lang,
    '--pages', `1-${o.maxPages}`,
    input, output,
  ];
}

export async function ocrToolAvailable(): Promise<boolean> {
  try {
    await run('ocrmypdf', ['--version'], { timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

export async function ocrPdf(
  bookId: string,
  url: string,
  o: OcrOpts = DEFAULT_OCR,
): Promise<{ pdf: Uint8Array; warnings: string[] }> {
  const warnings: string[] = [`ocr language ${o.lang} — language coverage limits apply`];
  let raw: Uint8Array;
  const cached = path.join(cacheDir(), 'content', bookId, 'raw.bin');
  try {
    raw = new Uint8Array(await readFile(cached));
  } catch {
    const res = await guardedFetch(url, { maxBytes: 80 * 1024 * 1024, timeoutMs: 60_000 });
    if (res.status >= 400) throw new Error(`re-fetch failed: http ${res.status}`);
    raw = res.bytes;
    try {
      await ensureDir(path.dirname(cached));
      await writeFile(cached, raw);
    } catch { /* cache write is best-effort */ }
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'batreader-ocr-'));
  try {
    const inPath = path.join(dir, 'in.pdf');
    const outPath = path.join(dir, 'out.pdf');
    await writeFile(inPath, raw);
    await run('ocrmypdf', buildOcrArgs(inPath, outPath, o), { timeout: o.timeoutMs, maxBuffer: 1024 * 1024 });
    const pdf = new Uint8Array(await readFile(outPath));
    if (!pdf.length) throw new Error('ocrmypdf produced empty output');
    if (o.maxPages > 0) warnings.push(`page cap 1-${o.maxPages} — later pages not OCRed`);
    return { pdf, warnings };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
