type BookText = { sections: { blocks: string[] }[] };
type Position = { sectionIdx: number; anchor?: { block: number; offset: number } };

export function readingText(raw: string): string {
  return raw.replace(/^## /, '').replace(/\s+/g, ' ').trim();
}

function indexBook(doc: BookText) {
  let total = 0;
  const sections = doc.sections.map(section => {
    const start = total;
    let words = 0;
    const blocks = section.blocks.map(raw => {
      const text = readingText(raw);
      const position = { start: total, words };
      total += text.length + 1;
      words += text.match(/\S+/g)?.length ?? 0;
      return position;
    });
    return { start, words, blocks };
  });
  return { total, sections };
}

// Documents are immutable. Reuse the offsets when saving a new location on scroll.
const indexes = new WeakMap<BookText, ReturnType<typeof indexBook>>();

export function readingStats(doc: BookText, { sectionIdx, anchor }: Position) {
  let index = indexes.get(doc);
  if (!index) {
    index = indexBook(doc);
    indexes.set(doc, index);
  }
  const section = index.sections[sectionIdx];
  if (!section || !index.total) return { percent: 0, minutesLeft: 0 };
  const block = anchor?.block ?? 0;
  const at = section.blocks[block] ?? { start: section.start, words: 0 };
  const offset = anchor?.offset ?? 0;
  const prefix = offset ? readingText(doc.sections[sectionIdx].blocks[block] ?? '').slice(0, offset) : '';
  const remaining = section.words - at.words - (prefix.match(/\S+/g)?.length ?? 0);
  return {
    percent: Math.min(100, Math.round(100 * (at.start + prefix.length) / index.total)),
    minutesLeft: Math.max(0, Math.ceil(remaining / 220)),
  };
}
