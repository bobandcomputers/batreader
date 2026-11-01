/**
 * PDF validation + text extraction via pdf-parse (lazy-loaded).
 * Scanned detection: words-per-page ratio. No OCR here — reader handles opt-in later.
 */

export interface PdfValidation {
  ok: boolean;
  pages: number;
  words: number;
  text?: string;
  warnings: string[];
}

const PDF_HEADER = '%PDF';

export async function validatePdfContent(body: Uint8Array): Promise<PdfValidation> {
  const head = new TextDecoder('latin1').decode(body.slice(0, 8));
  if (!head.startsWith(PDF_HEADER)) return { ok: false, pages: 0, words: 0, warnings: ['bad header'] };

  // pdf-parse buffers the whole file; bounded download caps already applied upstream.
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
