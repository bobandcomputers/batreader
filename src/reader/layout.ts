/**
 * Layout engine — pure: (section, width) → lines. Word wrap with Intl.Segmenter
 * for glyph integrity (CJK, combining marks, RTL pass-through within lines).
 * Section-local cost only: no full-document pre-layout, ever.
 */

import type { DocImage, DocSection } from './doc-model.js';
import { visualWidth } from '../util/text.js';

// Section IDs such as s:0:p1 are only unique inside their own book.
const layoutCache = new Map<DocSection, { width: number; lines: string[] }>();
const WORD_SEG = new Intl.Segmenter('und', { granularity: 'word' });
const GRAPHEME_SEG = new Intl.Segmenter('und', { granularity: 'grapheme' });
const IMAGE_LINE = '\u0001batreader-image:';

export function imageLayoutLine(id: string, row: number): string {
  return `${IMAGE_LINE}${id}:${row}`;
}

export function imageCaptionLine(id: string): string {
  return `${IMAGE_LINE}${id}:caption`;
}

export function imageLayoutId(line: string): { id: string; row: number } | null {
  const match = line.match(/^\u0001batreader-image:([\w-]+):(\d+|caption)$/);
  return match ? { id: match[1]!, row: match[2] === 'caption' ? -1 : Number(match[2]) } : null;
}

export function isImageLayoutLine(line: string): boolean {
  return imageLayoutId(line) !== null;
}

export function imageFrameRows(image: DocImage, width: number): number {
  const aspect = image.width && image.height ? image.height / image.width : 0.75;
  return Math.max(3, Math.min(18, Math.round(Math.max(1, Math.min(width, 72)) * aspect / 2)));
}

export function layoutSection(section: DocSection, width: number): string[] {
  const hit = layoutCache.get(section);
  if (hit?.width === width) return hit.lines;

  const out: string[] = [];
  const images = [...(section.images ?? [])].sort((a, b) => a.afterBlock - b.afterBlock);
  let imageIndex = 0;
  const appendImages = (afterBlock: number): void => {
    while (images[imageIndex]?.afterBlock === afterBlock) {
      const image = images[imageIndex++]!;
      for (let row = 0; row < imageFrameRows(image, width); row++) out.push(imageLayoutLine(image.id, row));
      if (image.caption) out.push(imageCaptionLine(image.id));
      out.push('');
    }
  };

  if (section.title) {
    const heading = `## ${section.title}`;
    for (const part of heading.slice(3).split('\n')) {
      for (const line of wrapParagraph(part, width)) out.push('## ' + line);
    }
    out.push('');
  }
  appendImages(0);
  for (let blockIndex = 0; blockIndex < section.blocks.length; blockIndex++) {
    const block = section.blocks[blockIndex]!;
    if (block.startsWith('## ')) {
      for (const part of block.slice(3).split('\n')) {
        for (const line of wrapParagraph(part, width)) out.push('## ' + line);
      }
      out.push('');
      appendImages(blockIndex + 1);
      continue;
    }
    for (const para of block.split(/\n\n+/)) {
      const wrapped = wrapParagraph(para, width);
      out.push(...wrapped, '');
    }
    appendImages(blockIndex + 1);
  }
  while (imageIndex < images.length) appendImages(images[imageIndex]!.afterBlock);
  // small bounded cache; width changes are reflow-next-frame anyway
  if (layoutCache.size > 128) layoutCache.clear();
  layoutCache.set(section, { width, lines: out });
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
  const lines: string[] = [];
  let line = '';
  let used = 0;
  const append = (part: string, size: number): void => {
    if (line && used + size > width) {
      lines.push(line.trimEnd());
      line = '';
      used = 0;
    }
    if (!line && !part.trim()) return;
    line += part;
    used += size;
  };
  const flush = (token: string): void => {
    const size = visualWidth(token);
    if (size <= width) append(token, size);
    else {
      // A long token may follow a partial line. Each grapheme can take two cells.
      for (const part of GRAPHEME_SEG.segment(token)) append(part.segment, visualWidth(part.segment));
    }
  };
  // Intl.Segmenter separates punctuation from words. Keep opening quotes with
  // the next word and closing punctuation with the last, even at a line break.
  let token = '';
  for (const { segment } of WORD_SEG.segment(text)) {
    const continues = /^[\p{Pe}\p{Pf}.,;:!?…、。，；：！？"'-]/u.test(segment) && token.trim();
    if (token && !continues && !/^[\p{Ps}\p{Pi}"']+$/u.test(token)) {
      flush(token);
      token = '';
    }
    token += segment;
  }
  if (token) flush(token);
  if (line) lines.push(line.trimEnd());
  return lines.length ? lines : [''];
}
