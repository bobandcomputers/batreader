/** Format-independent reader document model. Never fabricates structure or metadata. */
import type { PdfCrop } from '../verify/pdf-crop.js';

export interface ReaderDocument {
  bookId: string;
  format: 'epub' | 'pdf' | 'txt' | 'html';
  meta: { title?: string; author?: string; sourceUrl?: string };
  toc: { title: string; sectionIdx: number }[];
  sections: DocSection[];
  warnings: string[];
  /** Little/no extractable text (scanned) — OCR is offered, opt-in only. */
  needsOcr?: boolean;
}

export interface DocSection {
  stableId: string;
  kind: 'chapter' | 'implicit' | 'heading';
  title?: string;
  blocks: string[];
  /** Images appear before the text block at afterBlock, or after all text at blocks.length. */
  images?: DocImage[];
  page?: number;              // pdf page anchor if available
  pageEnd?: number;           // pdf: last page this section covers (chunks span pages)
}

export interface DocImage {
  id: string;
  alt: string;
  caption?: string;
  afterBlock: number;
  width?: number;
  height?: number;
  mediaType: string;
  /** Internal EPUB or extracted-PDF asset path. Stripped from browser JSON. */
  resource?: string;
  /** Host-only rendering instructions for a diagram in the saved PDF. */
  crop?: PdfCrop;
  /** PDF page number, 1-based. */
  page?: number;
}

export function stableIdFor(bookId: string, idx: number, hints?: string): string {
  return hints ? `s:${idx}:${hints.slice(0, 40)}` : `s:${idx}:${bookId}`;
}
