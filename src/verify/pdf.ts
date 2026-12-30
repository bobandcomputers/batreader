/**
 * PDF validation + text extraction via pdf-parse's bundled pdf.js (lazy-loaded).
 * Scanned detection: words-per-page ratio. No OCR here — reader handles opt-in later.
 */

import { createRequire } from 'node:module';
import jpeg from 'jpeg-js';
import { canRenderPdfCrops } from './pdf-crop.js';
import { findVectorFigures, type PageFigures, type PdfFigure } from './pdf-figures.js';
import { detectPdfHeadingSpans, pdfTextLines, type PdfTextLine } from './pdf-headings.js';

export interface PdfValidation {
  ok: boolean;
  pages: number;
  words: number;
  text?: string;
  warnings: string[];
}

const PDF_HEADER = '%PDF';

/* The bundled pdf.js build pdf-parse ships (pinned to its default version).
 * Required lazily and directly — pdf-parse itself never exposes the document
 * object, and the outline/metadata/per-page text all need it. */
let pdfjs: any = null;
async function pdfjsLib(): Promise<any> {
  if (pdfjs) return pdfjs;
  const req = createRequire(import.meta.url);
  installNodeJpegImage();
  pdfjs = req('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js');
  pdfjs.disableWorker = true;
  // pdf.js 1.10 reads defaults from its exported PDFJS namespace. The
  // pdf-parse wrapper sets this namespace value before opening a document;
  // keep the direct per-page reader on the same worker-free path.
  if (pdfjs.PDFJS) {
    pdfjs.PDFJS.disableWorker = true;
    // The Node reader has no document/style tree. Embedded fonts are still
    // usable for text extraction without injecting @font-face rules.
    pdfjs.PDFJS.disableFontFace = true;
    // Unsupported optional color metadata is recoverable and can otherwise
    // flood the host terminal while the text layer is being extracted.
    pdfjs.PDFJS.verbosity = pdfjs.PDFJS.VERBOSITY_LEVELS?.errors ?? 0;
  }
  return pdfjs;
}

function installNodeJpegImage(): void {
  if (typeof (globalThis as typeof globalThis & { Image?: unknown }).Image !== 'undefined') return;
  class NodeJpegImage {
    width = 0;
    height = 0;
    data = new Uint8Array();
    onload: () => void = () => undefined;
    onerror: (error?: unknown) => void = () => undefined;

    set src(value: string) {
      void (async () => {
        try {
          const response = await fetch(value);
          if (!response.ok) throw new Error(`JPEG resource returned ${response.status}`);
          const decoded = jpeg.decode(new Uint8Array(await response.arrayBuffer()), { maxResolutionInMP: 12, maxMemoryUsageInMB: 192 });
          this.width = decoded.width;
          this.height = decoded.height;
          this.data = new Uint8Array(decoded.data);
          this.onload();
        } catch (error) {
          this.onerror(error);
        }
      })();
    }
  }
  (globalThis as typeof globalThis & { Image?: unknown }).Image = NodeJpegImage;
}

async function pdfjsDoc(body: Uint8Array): Promise<any> {
  const lib = await pdfjsLib();
  // pdf.js 1.10 treats Node Buffer differently from a browser-style typed
  // array and can reject an otherwise valid cross-reference table. Keep the
  // document input in the format used by its browser path.
  return await lib.getDocument(new Uint8Array(body));
}

export async function validatePdfContent(body: Uint8Array): Promise<PdfValidation> {
  const head = new TextDecoder('latin1').decode(body.slice(0, 8));
  if (!head.startsWith(PDF_HEADER)) return { ok: false, pages: 0, words: 0, warnings: ['bad header'] };

  // pdf-parse buffers the whole file; bounded download caps already applied upstream.
  await pdfjsLib();
  const buf = Buffer.from(body);
  const mod = await import('pdf-parse/lib/pdf-parse.js');
  const parsed = await (mod.default as (b: Buffer, opts?: unknown) => Promise<{ numpages: number; text: string }>)(buf, {});
  const pages = parsed.numpages ?? 0;
  const text = parsed.text ?? '';
  const words = text.split(/\s+/).filter(Boolean).length;
  const warnings: string[] = [];
  if (text.includes('\f') === false && pages > 3) warnings.push('page_breaks_unavailable');
  return { ok: pages > 0 || words > 0, pages, words, text, warnings };
}

export interface PdfPages {
  count: number;
  /** Extracted text per page, 0-based index = page − 1. */
  pages: string[];
  /** Intrinsic page dimensions in PDF points, aligned with pages. */
  sizes: Array<{ width: number; height: number }>;
  /** Offsets of high-confidence, typographically distinct subheadings per page. */
  headingSpans: Array<Array<{ start: number; end: number }>>;
  /** Embedded pixels and bounded diagram regions in page operator order. */
  images: Array<Array<PdfImage | PdfFigure>>;
  missingRenderer: boolean;
  title?: string;
  author?: string;
}

export interface PdfImage {
  width: number;
  height: number;
  /** Normalized RGBA pixels, row-major. */
  data: Uint8Array;
}

const MIN_PDF_FIGURE_EDGE = 16;

/**
 * Per-page text extraction straight from pdf.js. pdf-parse's output has no
 * page boundaries (its pages are joined with '\n\n'), so "Page N" sections
 * built from it are fake — this is the real thing: one section per PDF page,
 * plus the document's embedded title/author for the library listing.
 */
export async function pdfPages(body: Uint8Array): Promise<PdfPages> {
  const head = new TextDecoder('latin1').decode(body.slice(0, 8));
  if (!head.startsWith(PDF_HEADER)) throw new Error('not a pdf (bad header)');
  const doc = await pdfjsDoc(body);
  try {
    const pages: string[] = [];
    const sizes: Array<{ width: number; height: number }> = [];
    const pageTextLines: PdfTextLine[][] = [];
    const images: PdfPages['images'] = [];
    let canCrop: boolean | undefined;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const view = page.view as number[] | undefined;
      const width = view ? Math.abs(view[2]! - view[0]!) : 612;
      const height = view ? Math.abs(view[3]! - view[1]!) : 792;
      const tc = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false });
      // Preserve pdf-parse's per-baseline line assembly and record conservative
      // heading spans separately so raw page text and chapter detection stay intact.
      const textLines = pdfTextLines(tc.items, tc.styles ?? {});
      const text = textLines.map(line => line.text).join('\n');
      pages.push(text);
      sizes.push({ width, height });
      pageTextLines.push(textLines);
      const ops = await page.getOperatorList().catch(() => null);
      const figures = ops && canCrop !== false ? findVectorFigures(page, pdfjs, ops, tc.items) : undefined;
      if (figures) canCrop ??= await canRenderPdfCrops();
      images.push(await extractPdfImages(page, pdfjs, ops, canCrop ? figures : undefined));
      page.cleanup?.();
    }
    const repeatedLines = new Map<string, number>();
    for (const lines of pageTextLines) {
      for (const line of new Set(lines.map(item => item.text.trim().toLocaleLowerCase()).filter(Boolean))) {
        repeatedLines.set(line, (repeatedLines.get(line) ?? 0) + 1);
      }
    }
    const repeated = new Set([...repeatedLines].filter(([, count]) => count > 1).map(([line]) => line));
    const headingSpans = pageTextLines.map(lines => detectPdfHeadingSpans(lines, repeated));
    const meta = await doc.getMetadata().catch(() => null);
    const clean = (s: unknown): string | undefined =>
      typeof s === 'string' && s.trim() ? s.replace(/\s+/g, ' ').trim().slice(0, 200) : undefined;
    return {
      count: doc.numPages,
      pages,
      sizes,
      headingSpans,
      images,
      missingRenderer: canCrop === false,
      title: clean((meta as any)?.info?.Title),
      author: clean((meta as any)?.info?.Author),
    };
  } finally {
    await doc.destroy();
  }
}

async function extractPdfImages(page: any, lib: any, ops: any, figures?: PageFigures): Promise<Array<PdfImage | PdfFigure>> {
  if (!ops) return [];
  const imageOps = new Set([lib.OPS.paintImageXObject, lib.OPS.paintJpegXObject, lib.OPS.paintImageXObjectRepeat]);
  const images: Array<PdfImage | PdfFigure> = [];
  let pixels = 0;
  for (let i = 0; i < ops.fnArray.length; i++) {
    const figure = figures?.byOperator.get(i);
    if (figure) images.push(figure);
    if (!imageOps.has(ops.fnArray[i]) || figures?.covered.has(i)) continue;
    const id = ops.argsArray[i]?.[0];
    if (typeof id !== 'string') continue;
    const object = await new Promise<any>(resolve => page.objs.get(id, resolve));
    const image = normalizePdfImage(object);
    if (!image || pixels + image.width * image.height > 48_000_000) continue;
    images.push(image);
    pixels += image.width * image.height;
  }
  return images;
}

function normalizePdfImage(object: any): PdfImage | undefined {
  const width = Number(object?.width);
  const height = Number(object?.height);
  const raw = object?.data;
  // PDF.js exposes tiny raster masks used for text, bullets and punctuation
  // through the same operators as photographs. They are not standalone book
  // figures and produce a column of dots when placed after the page text.
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < MIN_PDF_FIGURE_EDGE || height < MIN_PDF_FIGURE_EDGE || width * height > 12_000_000 || !raw) return;
  const source = raw instanceof Uint8Array
    ? raw
    : raw.buffer instanceof ArrayBuffer
      ? new Uint8Array(raw.buffer, raw.byteOffset ?? 0, raw.byteLength)
      : undefined;
  if (!source) return;
  const count = width * height;
  const rgba = new Uint8Array(count * 4);
  const kind = Number(object.kind);
  if (kind === 3 || source.length === count * 4) {
    if (source.length < count * 4) return;
    rgba.set(source.subarray(0, count * 4));
  } else if (kind === 2 || source.length === count * 3) {
    if (source.length < count * 3) return;
    for (let i = 0; i < count; i++) {
      rgba[i * 4] = source[i * 3]!;
      rgba[i * 4 + 1] = source[i * 3 + 1]!;
      rgba[i * 4 + 2] = source[i * 3 + 2]!;
      rgba[i * 4 + 3] = 255;
    }
  } else if (kind === 1 || source.length === count || source.length === Math.ceil(count / 8)) {
    const packed = source.length === Math.ceil(count / 8) && source.length !== count;
    for (let i = 0; i < count; i++) {
      const value = packed ? ((source[i >> 3]! >> (7 - (i & 7))) & 1) * 255 : source[i]!;
      rgba[i * 4] = value;
      rgba[i * 4 + 1] = value;
      rgba[i * 4 + 2] = value;
      rgba[i * 4 + 3] = 255;
    }
  } else return;
  return { width, height, data: rgba };
}

export interface PdfOutlineEntry {
  title: string;
  /** 1-based page the outline item points at. */
  page: number;
}

/**
 * The PDF's embedded outline (bookmarks) — real chapter titles with their
 * pages. Top level only (a book's chapters); a lone top-level item wrapping
 * everything under a "Contents" node is unwrapped first. Unresolvable
 * destinations are skipped, never fatal.
 */
export async function pdfOutline(body: Uint8Array): Promise<PdfOutlineEntry[]> {
  try {
    const doc = await pdfjsDoc(body);
    try {
      let items = await doc.getOutline();
      if (!Array.isArray(items) || items.length === 0) return [];
      if (items.length === 1 && Array.isArray(items[0]!.items) && items[0]!.items.length > 1) {
        items = items[0]!.items; // a "Contents" node wrapping the real chapters
      }
      const out: PdfOutlineEntry[] = [];
      for (const item of items.slice(0, 500)) {
        const title = typeof item?.title === 'string' ? item.title.replace(/\s+/g, ' ').trim() : '';
        if (!title) continue;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (!Array.isArray(dest) || !dest[0]) continue;
          const pageIdx = await doc.getPageIndex(dest[0]); // 0-based
          out.push({ title: title.slice(0, 80), page: pageIdx + 1 });
        } catch { /* unresolvable destination — skip the entry */ }
      }
      return out;
    } finally {
      doc.destroy?.();
    }
  } catch {
    return []; // no outline, or a pdf.js too old to give one — the fallbacks handle it
  }
}

/** Reader path: extract document sections (split on form-feed page markers when present). */
export function pdfSections(text: string, pages: number): { kind: 'implicit'; blocks: string[]; page: number }[] {
  const parts = text.split(/\f/).filter((p) => p.trim().length > 0);
  const perPage = parts.length > 1;
  const chunks = perPage
    ? parts.map((t, i) => ({ t, page: i + 1 }))
    : splitEvenChunks(text, Math.max(1, Math.min(pages, 200))).map((t, i) => ({ t, page: i + 1 }));
  return chunks.map(({ t, page }) => ({
    kind: 'implicit' as const,
    page,
    blocks: t.split(/\n{2,}/).map((b) => b.replace(/[ \t]+/g, ' ').trim()).filter((b) => b.length > 1),
  }));
}

function splitEvenChunks(text: string, count: number): string[] {
  if (count <= 1) return [text];
  const size = Math.ceil(text.length / count);
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}
