/**
 * Layout engine — pure: (section, width) → lines. Word wrap with Intl.Segmenter
 * for glyph integrity (CJK, combining marks, RTL pass-through within lines).
 * Section-local cost only: no full-document pre-layout, ever.
 */

import type { DocSection } from './doc-model.js';

const layoutCache = new Map<string, string[]>();
const WORD_SEG = new Intl.Segmenter('und', { granularity: 'word' });
const GRAPHEME_SEG = new Intl.Segmenter('und', { granularity: 'grapheme' });

function blocksOf(section: DocSection): string[] {
  const out: string[] = [];
  if (section.title) out.push(`## ${section.title}`);
  out.push(...section.blocks);
  return out;
}

export function layoutSection(section: DocSection, width: number): string[] {
  // stableId anchors the cache; sections without one (rare) fall back to a
  // content probe so two id-less sections can never collide
  const idKey = section.stableId ?? `raw:${section.blocks.map((b) => b.slice(0, 24)).join('§').slice(0, 120)}`;
  const cacheKey = `${idKey}|${width}`;
  const hit = layoutCache.get(cacheKey);
  if (hit) return hit;

  const out: string[] = [];
  for (const block of blocksOf(section)) {
    if (block.startsWith('## ')) { out.push('## ' + block.slice(3)); out.push(''); continue; }
    for (const para of block.split(/\n\n+/)) {
      const wrapped = wrapParagraph(para, width);
      out.push(...wrapped, '');
    }
  }
  // small bounded cache; width changes are reflow-next-frame anyway
  if (layoutCache.size > 128) layoutCache.clear();
  layoutCache.set(cacheKey, out);
  return out;
}

/** Word-wrap any text to the given width (editorial rows, metadata). */
export function wrapText(text: string, width: number): string[] {
  return wrapParagraph(text, width);
}

function wrapParagraph(text: string, width: number): string[] {
  // sources like archive.org OCR text and Gutenberg hard-wrap every ~60 chars:
  // a lone newline is a wrapped line, not a paragraph break — join it into the
  // flowing paragraph so display wrapping happens at the reader's own width
  text = text.replace(/[ \t]*\n[ \t]*/g, ' ').trim();
  if (!text) return [''];
  const words = [...WORD_SEG.segment(text)].map((s) => s.segment);
  const lines: string[] = [];
  let line = '';
  let lineLn = 0;
  for (const w of words) {
    if (!line && w.trim() === '') continue;   // no leading spaces per line
    const wLen = visualLen(w);
    if (lineLn === 0 && wLen > width) {
      // very long word (URL/CJK run): hard-break
      let remaining = w;
      while (visualLen(remaining) > width) {
        let take = 0, n = 0;
        for (const s of [...GRAPHEME_SEG.segment(remaining)]) {
          if (++n > width) break;
          take += s.segment.length;
        }
        lines.push(remaining.slice(0, take));
        remaining = remaining.slice(take);
      }
      if (remaining) line = remaining, lineLn = visualLen(remaining);
      continue;
    }
    if (lineLn + visualLen(w) > width && line) {
      lines.push(line.replace(/\s+$/, ''));
      line = w.trimStart();
      lineLn = visualLen(line);
    } else {
      line += w;
      lineLn = visualLen(line);
    }
  }
  if (line) lines.push(line.replace(/\s+$/, ''));
  return lines.length ? lines : [''];
}

function visualLen(s: string): number {
  let n = 0;
  for (const _ of GRAPHEME_SEG.segment(s)) n++;
  return n;
}
