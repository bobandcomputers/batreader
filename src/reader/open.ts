/**
 * Reader content pipeline: URL → content (local cache first, guarded fetch
 * second) → ReaderDocument. Opened books are saved locally with a meta record
 * and registered in the library, so re-reading never re-downloads. Reuses the
 * verification guard and magic-byte sniffing.
 */

import { guardedFetch, GuardError } from '../content/fetch.js';
import { stat as statFile } from 'node:fs/promises';
import { sniff } from '../verify/sniff.js';
import { sha256Hex } from '../util/hash.js';
import { cacheDir, ensureDir } from '../paths.js';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ReaderDocument } from './doc-model.js';
import { stableIdFor } from './doc-model.js';
import { extractHtml } from '../content/extract.js';
import { parseLanding, pickArchiveFile, archiveDownloadUrl, gutenbergTextUrl } from './resolve.js';
import { upsertLibrary, syncLibraryProgress } from './library.js';
import { readEpubContent } from './formats/epub-reader.js';
import { pdfSections } from '../verify/pdf.js';

export interface OpenResult {
  doc: ReaderDocument;
  fingerprint: string;
  warnings: string[];
}

interface ContentMeta { effectiveUrl: string; requestUrl: string; title?: string; author?: string; savedAt: number }

/** Write just the provenance record — shared with the local-import pipeline. */
export async function writeContentCacheFile(dir: string, meta: Omit<ContentMeta, 'savedAt'>): Promise<void> {
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ ...meta, savedAt: Date.now() } satisfies ContentMeta), 'utf8');
}

export async function openForReading(bookId: string, url: string, opts: { format?: string; rawOverride?: Uint8Array } = {}): Promise<OpenResult> {
  const warnings: string[] = [];
  let raw: Uint8Array;
  let effectiveUrl = url;
  let metaTitle: string | undefined;
  let metaAuthor: string | undefined;

  if (opts.rawOverride) {
    raw = opts.rawOverride;
  } else {
    const cached = await readContentCache(bookId);
    if (cached) {
      raw = cached.raw;
      effectiveUrl = cached.meta.effectiveUrl;
      metaTitle = cached.meta.title;
      metaAuthor = cached.meta.author;
    } else {
      const resolved = await resolveLanding(url, warnings);
      effectiveUrl = resolved?.url ?? url;
      metaTitle = resolved?.title;
      metaAuthor = resolved?.author;
      // local files (imported books, direct paths) never go through the HTTP guard
      raw = isLocalPath(effectiveUrl) ? await readLocalFile(effectiveUrl) : await fetchRaw(effectiveUrl, warnings);
      await writeContentCache(bookId, raw, { effectiveUrl, requestUrl: url, title: metaTitle, author: metaAuthor });
    }
  }
  const fingerprint = sha256Hex(raw.slice(0, 65_536)) + '-' + sha256Hex(raw).slice(0, 8);

  const built = await buildDocument(bookId, effectiveUrl, raw, opts.format, metaTitle, metaAuthor, warnings);
  if (!opts.rawOverride) {
    upsertLibrary({
      bookId, url: effectiveUrl, sourceUrl: url,
      format: built.doc.format, sizeBytes: raw.length, sections: built.doc.sections.length,
      title: built.doc.meta.title ?? metaTitle, author: built.doc.meta.author ?? metaAuthor,
    });
    void syncLibraryProgress(bookId);
  }
  return { ...built, fingerprint };
}

async function buildDocument(
  bookId: string,
  url: string,
  raw: Uint8Array,
  formatHint: string | undefined,
  metaTitle: string | undefined,
  metaAuthor: string | undefined,
  warnings: string[],
): Promise<{ doc: ReaderDocument; warnings: string[] }> {
  const kind = sniff(raw, contentTypeHint(url, formatHint));
  if (kind === 'epub' || kind === 'zip') {
    const doc = await readEpubContent(bookId, raw);
    return {
      doc: { ...doc, meta: { title: doc.meta.title ?? metaTitle, author: doc.meta.author ?? metaAuthor, sourceUrl: url } },
      warnings: [...warnings, ...doc.warnings],
    };
  }
  if (kind === 'pdf') {
    const { validatePdfContent } = await import('../verify/pdf.js');
    const v = await validatePdfContent(raw).catch(() => null);
    if (!v || !v.ok) throw new Error('invalid or unreadable pdf');
    // scanned detection: little or no extractable text. Keep whatever text
    // exists readable, flag for opt-in OCR instead of failing the document.
    const scanned = v.words < Math.max(10, v.pages * 10);
    if (scanned) warnings.push('little/no extractable text — likely scanned; OCR is opt-in (O in reader)');
    else if (v.pages > 0 && v.words / v.pages < 60) warnings.push('sparse text per page — possibly scanned');
    const sections = pdfSections(v.text ?? '', v.pages).map((s, i) => ({
      stableId: stableIdFor(bookId, i, `p${s.page}`),
      kind: 'implicit' as const,
      blocks: s.blocks,
      page: s.page,
    }));
    return {
      doc: {
        bookId, format: 'pdf',
        meta: { title: metaTitle, author: metaAuthor, sourceUrl: url },
        toc: [],
        sections,
        warnings: [...warnings, ...v.warnings],
        needsOcr: scanned,
      },
      warnings,
    };
  }
  if (kind === 'html' || kind === 'text') {
    const text = kind === 'html' ? extractHtml(new TextDecoder('utf-8', { fatal: false }).decode(raw)) : null;
    if (text) {
      const sections = text.sections.map((s, i) => ({
        stableId: stableIdFor(bookId, i, (s.title ?? 'p').slice(0, 30)),
        kind: s.kind === 'chapter' ? ('chapter' as const) : ('implicit' as const),
        title: s.title,
        blocks: s.blocks,
      }));
      return {
        doc: {
          bookId, format: 'html',
          meta: { title: metaTitle ?? text.title, author: metaAuthor, sourceUrl: url },
          toc: sections.filter((s) => s.title && s.kind === 'chapter').map((s, i) => ({ title: s.title!, sectionIdx: sections.indexOf(s) || i })),
          sections,
          warnings: [...warnings, ...(text.wordCount < 400 ? ['page has little text'] : [])],
        },
        warnings,
      };
    }
    return {
      doc: {
        bookId, format: 'txt',
        meta: { title: metaTitle, author: metaAuthor, sourceUrl: url },
        toc: [],
        sections: plainTextSections(new TextDecoder('utf-8', { fatal: false }).decode(raw), bookId),
        warnings,
      },
      warnings,
    };
  }
  throw new Error(`unsupported content kind: ${kind}`);
}

/* ---- local content cache: raw bytes + a meta record proving provenance ---- */

function contentDir(bookId: string): string {
  return path.join(cacheDir(), 'content', bookId);
}

async function readContentCache(bookId: string): Promise<{ raw: Uint8Array; meta: ContentMeta } | null> {
  try {
    const meta = JSON.parse(await readFile(path.join(contentDir(bookId), 'meta.json'), 'utf8')) as ContentMeta;
    if (!meta?.effectiveUrl) return null; // legacy cache without provenance — refetch once
    const raw = new Uint8Array(await readFile(path.join(contentDir(bookId), 'raw.bin')));
    if (!raw.length) return null;
    return { raw, meta };
  } catch {
    return null;
  }
}

async function writeContentCache(bookId: string, raw: Uint8Array, meta: Omit<ContentMeta, 'savedAt'>): Promise<void> {
  try {
    const dir = contentDir(bookId);
    await ensureDir(dir);
    await writeFile(path.join(dir, 'raw.bin'), raw);
    await writeContentCacheFile(dir, meta);
  } catch {
    // cache write is best-effort; reading still works, it just re-downloads next time
  }
}

function isLocalPath(url: string): boolean {
  return !/^https?:\/\//i.test(url);
}

const LOCAL_CAP_BYTES = 80 * 1024 * 1024;

async function readLocalFile(p: string): Promise<Uint8Array> {
  const st = await statFile(p).catch(() => null);
  if (!st || !st.isFile()) throw new Error(`local book not found: ${p}`);
  if (st.size > LOCAL_CAP_BYTES) throw new Error(`local file too large (${(st.size / 1048576).toFixed(0)} MB > 80 MB cap)`);
  return new Uint8Array(await readFile(p));
}

async function fetchRaw(url: string, warnings: string[]): Promise<Uint8Array> {
  try {
    const res = await guardedFetch(url, { maxBytes: 80 * 1024 * 1024, timeoutMs: 60_000 });
    if (res.status >= 400) throw new Error(`http ${res.status}`);
    if (!res.bytes.length) throw new Error('empty response');
    if (res.truncated) warnings.push('download truncated at size cap — content may be partial');
    return res.bytes;
  } catch (e) {
    if (e instanceof GuardError) throw new Error(`blocked: ${e.code} (${e.message})`);
    throw e;
  }
}

/**
 * Details/ebook pages name a book but rarely contain its text. Resolve known
 * landing pages to the real content file before the download, using each
 * site's public metadata API. Returns null when the URL is already content.
 */
async function resolveLanding(
  url: string,
  warnings: string[],
): Promise<{ url: string; title?: string; author?: string } | null> {
  const landing = parseLanding(url);
  try {
    if (landing.kind === 'archive') {
      const res = await guardedFetch(`https://archive.org/metadata/${encodeURIComponent(landing.itemId)}`, {
        timeoutMs: 15_000, maxBytes: 4 * 1024 * 1024, accept: 'application/json',
      });
      if (res.status >= 400) return null;
      const data = JSON.parse(new TextDecoder().decode(res.bytes)) as {
        files?: { name: string; format?: string; size?: string }[];
        metadata?: { title?: string | string[]; creator?: string | string[] };
      };
      const best = pickArchiveFile(data.files ?? []);
      if (!best) return null;
      const first = (v?: string | string[]): string | undefined => Array.isArray(v) ? v[0] : v;
      return {
        url: archiveDownloadUrl(landing.itemId, best),
        title: first(data.metadata?.title),
        author: first(data.metadata?.creator),
      };
    }
    if (landing.kind === 'gutenberg') {
      // the txt URL is stable; title/author arrive from the provider metadata when known
      return { url: gutenbergTextUrl(landing.ebookId) };
    }
  } catch {
    warnings.push('landing-page resolution failed — reading the page itself instead');
    return null;
  }
  return null;
}

function contentTypeHint(url: string, format?: string): string | undefined {
  const m = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  const ext = (m?.[1] ?? format ?? '').toLowerCase();
  if (ext === 'epub') return 'application/epub+zip';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'txt' || ext === 'htm' || ext === 'xhtml' || ext === 'html') return 'text/plain';
  return undefined;
}

function plainTextSections(text: string, bookId: string): ReaderDocument['sections'] {
  const paras = text.split(/\n\s*\n+/).map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  if (paras.length === 0) return [{ stableId: stableIdFor(bookId, 0), kind: 'implicit', blocks: [] }];
  const per = 8;
  const sections: ReaderDocument['sections'] = [];
  for (let i = 0; i < paras.length; i += per) {
    sections.push({ stableId: stableIdFor(bookId, sections.length), kind: 'implicit', blocks: paras.slice(i, i + per) });
  }
  return sections;
}
