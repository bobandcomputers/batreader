/**
 * Local book import — copy a file from the device into the library's content
 * cache (with provenance metadata), register it, and read it offline from
 * then on. The original file can move or vanish; the imported copy stays.
 */

import { stat, copyFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { sha1Hex } from '../util/hash.js';
import { cacheDir, ensureDir } from '../paths.js';
import { upsertLibrary } from './library.js';
import { writeContentCacheFile } from './open.js';

const IMPORT_CAP_BYTES = 80 * 1024 * 1024; // same cap as guarded downloads
/** Book file types both import and the local-disk scan accept. */
export const SUPPORTED = new Set(['.txt', '.epub', '.pdf', '.html', '.htm', '.md']);

export interface ImportOutcome {
  bookId: string;
  path: string;      // absolute source path
  title: string;
}

export interface ImportReport {
  imported: ImportOutcome[];
  failed: Array<{ path: string; reason: string }>;
}

export async function importLocalBook(rawPath: string): Promise<ImportReport> {
  const report: ImportReport = { imported: [], failed: [] };
  const source = path.resolve(rawPath.replace(/^~(?=[/\\]|$)/, () => homedir()));
  let st;
  try {
    st = await stat(source);
  } catch {
    report.failed.push({ path: rawPath, reason: 'file not found' });
    return report;
  }
  try {
    if (!st.isFile()) { report.failed.push({ path: rawPath, reason: 'not a regular file' }); return report; }
    if (st.size > IMPORT_CAP_BYTES) { report.failed.push({ path: rawPath, reason: `file too large (${(st.size / 1048576).toFixed(0)} MB > 80 MB cap)` }); return report; }
    const ext = path.extname(source).toLowerCase();
    if (!SUPPORTED.has(ext)) { report.failed.push({ path: rawPath, reason: `unsupported type "${ext || '?'}" — supported: txt, epub, pdf, html, md` }); return report; }

    const bookId = await sha1Hex(source);
    const dir = path.join(cacheDir(), 'content', bookId);
    await ensureDir(dir);
    await copyFile(source, path.join(dir, 'raw.bin'));
    const title = path.parse(source).name;
    await writeContentCacheFile(dir, { effectiveUrl: source, requestUrl: source, title });
    await upsertLibrary({
      bookId, url: source, sourceUrl: source,
      format: ext.replace('.', ''),
      sizeBytes: st.size,
    });
    report.imported.push({ bookId, path: source, title });
  } catch (e) {
    report.failed.push({ path: rawPath, reason: e instanceof Error ? e.message : String(e) });
  }
  return report;
}

export async function importMany(rawPaths: string[]): Promise<ImportReport> {
  const report: ImportReport = { imported: [], failed: [] };
  for (const p of rawPaths) {
    const r = await importLocalBook(p);
    report.imported.push(...r.imported);
    report.failed.push(...r.failed);
  }
  return report;
}
