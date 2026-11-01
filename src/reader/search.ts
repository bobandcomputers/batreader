/**
 * In-book search: pure match finder over laid-out sections, so a match's
 * lineOff is directly usable as a navigation target by the reader.
 */

import type { ReaderDocument } from './doc-model.js';
import { layoutSection } from './layout.js';

export interface BookMatch { sectionIdx: number; lineOff: number; excerpt: string }

export function findMatches(doc: ReaderDocument, query: string, width: number, limit = 200): BookMatch[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const out: BookMatch[] = [];
  for (let s = 0; s < doc.sections.length && out.length < limit; s++) {
    const lines = layoutSection(doc.sections[s], width);
    for (let l = 0; l < lines.length && out.length < limit; l++) {
      if (lines[l].toLowerCase().includes(q)) {
        out.push({ sectionIdx: s, lineOff: l, excerpt: lines[l].trim().slice(0, 80) });
      }
    }
  }
  return out;
}
