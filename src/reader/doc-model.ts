/** Format-independent reader document model. Never fabricates structure or metadata. */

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
  page?: number;              // pdf page anchor if available
  pageEnd?: number;           // pdf: last page this section covers (chunks span pages)
}

export function stableIdFor(bookId: string, idx: number, hints?: string): string {
  return hints ? `s:${idx}:${hints.slice(0, 40)}` : `s:${idx}:${bookId}`;
}
