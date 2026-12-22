import type { DocSection, ReaderDocument } from './doc-model.js';
import type { ProgressLocation, TextAnchor } from './persistence.js';
import { isImageLayoutLine, layoutSection } from './layout.js';
import { readingStats, readingText } from './reading-stats.js';

export { readingText };

function anchors(section: DocSection, width: number): TextAnchor[] {
  const lines = layoutSection(section, Math.max(8, width));
  const result: TextAnchor[] = [];
  let line = 0;
  if (section.title) {
    while (line < lines.length) {
      result.push({ block: 0, offset: 0 });
      if (!lines[line++]) break;
    }
  }
  section.blocks.forEach((block, index) => {
    let passedImage = false;
    while (line < lines.length && isImageLayoutLine(lines[line]!)) {
      result.push({ block: index, offset: 0 });
      line++;
      passedImage = true;
    }
    if (passedImage && lines[line] === '') {
      result.push({ block: index, offset: 0 });
      line++;
    }
    const text = readingText(block);
    let cursor = 0;
    // Layout emits a separator for each paragraph within a source block.
    const paragraphs = block.startsWith('## ') ? [block] : block.split(/\n\n+/);
    for (const paragraph of paragraphs) {
      const target = readingText(paragraph);
      const end = Math.max(cursor, text.indexOf(target, cursor)) + target.length;
      while (line < lines.length && lines[line] !== '') {
        const visible = readingText(lines[line]);
        const found = text.indexOf(visible, cursor);
        const offset = found >= 0 ? found : cursor;
        result.push({ block: index, offset });
        cursor = offset + visible.length;
        line++;
      }
      if (line < lines.length) { result.push({ block: index, offset: end }); line++; }
      cursor = end;
    }
  });
  return result;
}

export function anchorForLine(section: DocSection, width: number, line: number): TextAnchor {
  const mapped = anchors(section, width);
  return mapped[Math.max(0, Math.min(mapped.length - 1, line))] ?? { block: 0, offset: 0 };
}

export function lineForAnchor(section: DocSection, width: number, anchor: TextAnchor): number {
  const mapped = anchors(section, width);
  let best = 0;
  for (let i = 0; i < mapped.length; i++) {
    const at = mapped[i];
    if (at.block < anchor.block || (at.block === anchor.block && at.offset <= anchor.offset)) best = i;
    else break;
  }
  return best;
}

export function portableLocation(doc: ReaderDocument, saved?: ProgressLocation): ProgressLocation {
  let sectionIdx = saved?.sectionId ? doc.sections.findIndex(s => s.stableId === saved.sectionId) : (saved?.sectionIdx ?? 0);
  if (sectionIdx < 0 || sectionIdx >= doc.sections.length) sectionIdx = Math.max(0, Math.min(doc.sections.length - 1, saved?.sectionIdx ?? 0));
  const section = doc.sections[sectionIdx];
  const anchor = saved?.anchor ?? (section ? anchorForLine(section, saved?.textWidth ?? 78, saved?.lineOff ?? 0) : { block: 0, offset: 0 });
  const block = Math.max(0, Math.min((section?.blocks.length ?? 1) - 1, anchor.block));
  return { sectionIdx, sectionId: section?.stableId, lineOff: 0, anchor: { block, offset: Math.max(0, Math.min(readingText(section?.blocks[block] ?? '').length, anchor.offset)) } };
}

export function documentPercent(doc: ReaderDocument, location: ProgressLocation): number {
  return readingStats(doc, portableLocation(doc, location)).percent;
}
