/**
 * Reader content pipeline: local file → content (saved copy first) →
 * ReaderDocument. batreader reads books already on disk — no web fetching.
 * Opened books are registered in the library (and their bytes saved), so
 * re-reading is instant even if the original file later moves.
 */

import { stat as statFile } from 'node:fs/promises';
import { sniff } from '../verify/sniff.js';
import { hashKey, sha256Hex } from '../util/hash.js';
import { cacheDir, ensureDir } from '../paths.js';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { DocImage, ReaderDocument } from './doc-model.js';
import { stableIdFor } from './doc-model.js';
import { extractHtml } from '../content/extract.js';
import { upsertLibrary, syncLibraryProgress } from './library.js';
import { readEpubContent } from './formats/epub-reader.js';
import { isChapterHeading, TXT_CHAPTER_MAX_HEADINGS } from './txt-chapters.js';
import { txtSections } from './txt-chapters.js';

/** PDF outline → document TOC: a chapter's page maps to the READING CHUNK
 * containing it (sections span `perChunk` pages starting at page 1), duplicates
 * collapse, and a list that did not survive the mapping returns empty so the
 * heading fallback gets its chance. */
function outlineToToc(outline: { title: string; page: number }[], sectionCount: number, perChunk: number): ReaderDocument['toc'] {
  const seen = new Set<number>();
  const toc: ReaderDocument['toc'] = [];
  for (const item of [...outline].sort((a, b) => a.page - b.page)) {
    const sectionIdx = Math.min(Math.max(0, Math.floor((item.page - 1) / perChunk)), sectionCount - 1);
    if (seen.has(sectionIdx)) continue;
    seen.add(sectionIdx);
    toc.push({ title: item.title, sectionIdx });
  }
  return toc.length >= 2 ? toc : [];
}

/** Heading-based fallback: a chapter start is a PAGE whose first blocks look
 * like a chapter heading ("Chapter 7", "7. The Data Link Layer", فصل …); the
 * jump lands on the chunk containing that page. */
function detectPdfChapters(chunks: Array<{ pages: string[] }>): ReaderDocument['toc'] {
  const toc: ReaderDocument['toc'] = [];
  for (let chunkIdx = 0; chunkIdx < chunks.length && toc.length <= TXT_CHAPTER_MAX_HEADINGS; chunkIdx++) {
    for (const pageText of chunks[chunkIdx]!.pages) {
      const blocks = pageText.split(/\n{2,}/);
      let hit: string | null = null;
      for (const block of blocks.slice(0, 2)) {
        const firstLine = (block.split('\n')[0] ?? '').replace(/[ \t]+/g, ' ').trim();
        if (isChapterHeading(firstLine)) { hit = firstLine.replace(/\s*[.:]$/, ''); break; }
      }
      if (hit) { toc.push({ title: hit, sectionIdx: chunkIdx }); break; } // first heading in this chunk wins
    }
  }
  return toc.length >= 2 ? toc : [];
}

export interface OpenResult {
  doc: ReaderDocument;
  fingerprint: string;
  warnings: string[];
}

const PDF_HEADING_FINGERPRINT = 'pdf-headings-1';

interface ContentMeta { effectiveUrl: string; requestUrl: string; title?: string; author?: string; savedAt: number }

/** Write just the provenance record — shared with the local-import pipeline. */
export async function writeContentCacheFile(dir: string, meta: Omit<ContentMeta, 'savedAt'>): Promise<void> {
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ ...meta, savedAt: Date.now() } satisfies ContentMeta), 'utf8');
}

export async function openForReading(bookId: string, source: string, opts: { format?: string; rawOverride?: Uint8Array } = {}): Promise<OpenResult> {
  const warnings: string[] = [];
  if (/^https?:\/\//i.test(source)) {
    // batreader is a local reader: books come from disk (or a saved copy),
    // never from the network
    throw new Error('batreader opens local files only — import the book with `batreader import <file>` and read it from the library');
  }
  let raw: Uint8Array;
  let saved = false;
  let metaTitle: string | undefined;
  let metaAuthor: string | undefined;

  if (opts.rawOverride) {
    raw = opts.rawOverride;
  } else {
    const cached = await readContentCache(bookId);
    if (cached) {
      raw = cached.raw;
      saved = true;
      metaTitle = cached.meta.title;
      metaAuthor = cached.meta.author;
    } else {
      raw = await readLocalFile(source);
      saved = await writeContentCache(bookId, raw, { effectiveUrl: source, requestUrl: source, title: metaTitle, author: metaAuthor });
    }
  }
  const kind = sniff(raw, contentTypeHint(source, opts.format));
  const fingerprint = sha256Hex(raw.slice(0, 65_536)) + '-' + sha256Hex(raw).slice(0, 8)
    + (kind === 'pdf' ? `-${PDF_HEADING_FINGERPRINT}` : '');

  const built = await buildDocument(bookId, source, raw, opts.format, metaTitle, metaAuthor, warnings, { fingerprint, saved });
  if (!opts.rawOverride) {
    upsertLibrary({
      bookId, url: source, format: built.doc.format, sizeBytes: raw.length, sections: built.doc.sections.length,
      title: built.doc.meta.title ?? metaTitle, author: built.doc.meta.author ?? metaAuthor,
    });
    void syncLibraryProgress(bookId);
  }
  return { ...built, fingerprint };
}

async function buildDocument(
  bookId: string,
  source: string,
  raw: Uint8Array,
  formatHint: string | undefined,
  metaTitle: string | undefined,
  metaAuthor: string | undefined,
  warnings: string[],
  { fingerprint, saved }: { fingerprint: string; saved: boolean },
): Promise<{ doc: ReaderDocument; warnings: string[] }> {
  const kind = sniff(raw, contentTypeHint(source, formatHint));
  if (kind === 'epub' || kind === 'zip') {
    const doc = await readEpubContent(bookId, raw);
    return {
      doc: { ...doc, meta: { title: doc.meta.title ?? metaTitle, author: doc.meta.author ?? metaAuthor, sourceUrl: source } },
      warnings: [...warnings, ...doc.warnings],
    };
  }
  if (kind === 'pdf') {
    // true per-page extraction (pdf-parse's joined text has no page
    // boundaries) + the embedded outline for a real chapter list
    const { pdfPages, pdfOutline } = await import('../verify/pdf.js');
    const { readPdfImage } = await import('../verify/pdf-crop.js');
    const pdf = await pdfPages(raw).catch(() => null);
    if (!pdf || pdf.pages.length === 0) throw new Error('invalid or unreadable pdf');
    // scanned detection: little or no extractable text. Keep whatever text
    // exists readable, flag for opt-in OCR instead of failing the document.
    const words = pdf.pages.reduce((n, t) => n + (t.match(/\S+/g)?.length ?? 0), 0);
    const scanned = words < Math.max(10, pdf.pages.length * 10);
    if (scanned) warnings.push('little/no extractable text — likely scanned; OCR is opt-in (O in reader)');
    else if (words / pdf.pages.length < 60) warnings.push('sparse text per page — possibly scanned');
    if (pdf.missingRenderer) warnings.push('Some PDF diagrams need Poppler (pdftoppm) installed on the host.');

    // Pages are grouped into reading chunks: a single PDF page is barely a
    // screen of text, so one-section-per-page makes every scroll gesture hop
    // page-to-page with half-empty screens between. A handful of pages per
    // section keeps scrolling continuous (the flow logic lives at chunk
    // edges); chapter jumps stay page-accurate via pageToSection.
    const perChunk = Math.max(1, Math.min(10, Math.ceil(pdf.pages.length / 200)));
    const chunks: Array<{ blocks: string[]; images: DocImage[]; pages: string[]; firstPage: number; lastPage: number }> = [];
    const pdfImageDir = await ensureDir(path.join(contentDir(bookId), 'pdf-images'));
    for (let i = 0; i < pdf.pages.length; i += perChunk) {
      const pageTexts = pdf.pages.slice(i, i + perChunk);
      const blocks: string[] = [];
      const images: DocImage[] = [];
      for (let pageOffset = 0; pageOffset < pageTexts.length; pageOffset++) {
        const pageNumber = i + pageOffset + 1;
        const pageIndex = pageNumber - 1;
        const markedPage = markPdfHeadings(pageTexts[pageOffset]!, pdf.headingSpans[pageIndex] ?? []);
        blocks.push(...markedPage.split(/\n{2,}/).map(b => b.replace(/[ \t]+/g, ' ').trim()).filter(b => b.length > 1));
        for (let imageIndex = 0; imageIndex < (pdf.images[pageNumber - 1]?.length ?? 0); imageIndex++) {
          const image = pdf.images[pageNumber - 1]![imageIndex]!;
          if ('crop' in image) {
            const { crop, alt } = image;
            // Re-importing a different PDF at the same path must invalidate both
            // the host's crop and the paired browser's cached media URL.
            const id = `pdf-${pageNumber}-figure-${hashKey(fingerprint, JSON.stringify(crop))}`;
            const resource = `pdf-images/${id}.png`;
            if (!saved) {
              try { await readPdfImage(contentDir(bookId), resource, crop, raw); }
              catch { continue; } // An optional renderer must never prevent reading the text.
            }
            images.push({
              id, alt, afterBlock: blocks.length, width: crop.width, height: crop.height,
              mediaType: 'image/png', resource, page: pageNumber, crop,
            });
            continue;
          }
          const id = `pdf-${pageNumber}-image-${imageIndex}-${fingerprint}`;
          const png = new PNG({ width: image.width, height: image.height });
          png.data.set(image.data);
          await writeFile(path.join(pdfImageDir, `${id}.png`), PNG.sync.write(png));
          images.push({
            id,
            alt: `Illustration on page ${pageNumber}`,
            afterBlock: blocks.length,
            width: image.width,
            height: image.height,
            mediaType: 'image/png',
            resource: `pdf-images/${id}.png`,
            page: pageNumber,
          });
        }
      }
      chunks.push({
        blocks,
        images,
        pages: pageTexts,
        firstPage: i + 1,
        lastPage: Math.min(pdf.pages.length, i + perChunk),
      });
    }
    const sections = chunks.map((c, i) => ({
      stableId: stableIdFor(bookId, i, `p${c.firstPage}`),
      kind: 'implicit' as const,
      blocks: c.blocks,
      images: c.images,
      page: c.firstPage,
      pageEnd: c.lastPage,
    }));

    // chapter list: the PDF's own outline (bookmarks) first — real titles,
    // real pages. Without one, chapter-shaped headings detected on page tops
    // (same heuristics the txt reader uses) group the pages instead. With
    // neither, the sidebar falls back to grouped page ranges (reader side).
    let toc: ReaderDocument['toc'] = outlineToToc(await pdfOutline(raw).catch(() => []), chunks.length, perChunk);
    if (toc.length < 2) toc = detectPdfChapters(chunks);
    return {
      doc: {
        bookId, format: 'pdf',
        meta: { title: pdf.title ?? metaTitle, author: pdf.author ?? metaAuthor, sourceUrl: source },
        toc,
        sections,
        warnings,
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
          meta: { title: metaTitle ?? text.title, author: metaAuthor, sourceUrl: source },
          toc: sections.filter((s) => s.title && s.kind === 'chapter').map((s, i) => ({ title: s.title!, sectionIdx: sections.indexOf(s) || i })),
          sections,
          warnings: [...warnings, ...(text.wordCount < 400 ? ['page has little text'] : [])],
        },
        warnings,
      };
    }
    const txt = txtSections(new TextDecoder('utf-8', { fatal: false }).decode(raw), bookId, (idx, hint) => stableIdFor(bookId, idx, hint));
    return {
      doc: {
        bookId, format: 'txt',
        meta: { title: metaTitle, author: metaAuthor, sourceUrl: source },
        toc: txt.toc,
        sections: txt.sections,
        warnings,
      },
      warnings,
    };
  }
  throw new Error(`unsupported content kind: ${kind}`);
}

function markPdfHeadings(text: string, spans: Array<{ start: number; end: number }>): string {
  if (!spans.length) return text;
  let result = '';
  let cursor = 0;
  for (const span of spans) {
    result += text.slice(cursor, span.start);
    if (result && !result.endsWith('\n\n')) result += result.endsWith('\n') ? '\n' : '\n\n';
    result += `## ${text.slice(span.start, span.end).trim()}`;
    cursor = span.end;
    if (text[cursor] === '\n') cursor++;
    result += '\n\n';
  }
  result += text.slice(cursor);
  return result.replace(/^\n+|\n+$/g, '');
}

/* ---- local content cache: raw bytes + a meta record proving provenance ---- */

function contentDir(bookId: string): string {
  return path.join(cacheDir(), 'content', bookId);
}

async function readContentCache(bookId: string): Promise<{ raw: Uint8Array; meta: ContentMeta } | null> {
  try {
    const meta = JSON.parse(await readFile(path.join(contentDir(bookId), 'meta.json'), 'utf8')) as ContentMeta;
    if (!meta?.effectiveUrl) return null;
    const raw = new Uint8Array(await readFile(path.join(contentDir(bookId), 'raw.bin')));
    if (!raw.length) return null;
    return { raw, meta };
  } catch {
    return null;
  }
}

async function writeContentCache(bookId: string, raw: Uint8Array, meta: Omit<ContentMeta, 'savedAt'>): Promise<boolean> {
  try {
    const dir = contentDir(bookId);
    await ensureDir(dir);
    await writeFile(path.join(dir, 'raw.bin'), raw);
    await writeContentCacheFile(dir, meta);
    return true;
  } catch {
    // cache write is best-effort; reading still works, it just re-reads next time
    return false;
  }
}

const LOCAL_CAP_BYTES = 80 * 1024 * 1024;

async function readLocalFile(p: string): Promise<Uint8Array> {
  const st = await statFile(p).catch(() => null);
  if (!st || !st.isFile()) throw new Error(`local book not found: ${p}`);
  if (st.size > LOCAL_CAP_BYTES) throw new Error(`local file too large (${(st.size / 1048576).toFixed(0)} MB > 80 MB cap)`);
  return new Uint8Array(await readFile(p));
}

function contentTypeHint(source: string, format?: string): string | undefined {
  const m = source.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  const ext = (m?.[1] ?? format ?? '').toLowerCase();
  if (ext === 'epub') return 'application/epub+zip';
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'txt' || ext === 'htm' || ext === 'xhtml' || ext === 'html') return 'text/plain';
  return undefined;
}
