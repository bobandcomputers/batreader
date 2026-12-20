import { useEffect, useMemo, useState } from 'react';
import { readingText } from '../../reader/reading-stats.js';

type Point = { block: number; offset: number };
type Passage = { sectionIdx: number; start: Point; end: Point };
type Section = { blocks: string[]; title?: string };

function selectedPoint(node: Node, offset: number): Point | undefined {
  const parent = node instanceof Element ? node : node.parentElement;
  const block = parent?.closest<HTMLElement>('.book-text [data-block]');
  if (!block) return;
  const prefix = document.createRange();
  prefix.selectNodeContents(block);
  prefix.setEnd(node, offset);
  return { block: Number(block.dataset.block), offset: prefix.toString().length };
}

function compare(a: Point, b: Point) {
  return a.block - b.block || a.offset - b.offset;
}

function excerpt(section: Section, { start, end }: Passage) {
  const parts: string[] = [];
  for (let i = start.block; i <= end.block && parts.join(' ').length < 180; i++) {
    parts.push(readingText(section.blocks[i]).slice(i === start.block ? start.offset : 0, i === end.block ? end.offset : undefined));
  }
  const text = parts.join(' ').trim();
  return text.length > 180 ? text.slice(0, 180) + '…' : text;
}

export function useHighlights(fingerprint: string | undefined, sectionIdx: number, notify: (message: string) => void) {
  const key = `batreader.highlights.${fingerprint}`;
  const [passages, setPassages] = useState<Passage[]>([]);
  const [selection, setSelection] = useState<Passage>();

  useEffect(() => {
    if (!fingerprint) return;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (Array.isArray(saved)) setPassages(saved.filter(item => item?.start && item?.end && Number.isInteger(item.sectionIdx)));
    } catch { notify('Saved highlights could not be opened.'); }
  }, [fingerprint, key, notify]);

  useEffect(() => {
    function changed() {
      const selected = window.getSelection();
      const range = selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0) : null;
      if (range) {
        const start = selectedPoint(range.startContainer, range.startOffset);
        const end = selectedPoint(range.endContainer, range.endOffset);
        if (start && end && range.toString().trim()) {
          setSelection({ sectionIdx, start, end });
          return;
        }
      }
      setSelection(undefined);
    }
    setSelection(undefined);
    document.addEventListener('selectionchange', changed);
    return () => document.removeEventListener('selectionchange', changed);
  }, [sectionIdx]);

  function save(next: Passage[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setPassages(next);
      return true;
    } catch { notify('This browser could not save your highlights.'); return false; }
  }

  function add() {
    if (!selection) return;
    const merged = { ...selection };
    const next = passages.filter(item => {
      if (item.sectionIdx !== sectionIdx || compare(item.end, merged.start) < 0 || compare(item.start, merged.end) > 0) return true;
      if (compare(item.start, merged.start) < 0) merged.start = item.start;
      if (compare(item.end, merged.end) > 0) merged.end = item.end;
      return false;
    });
    next.push(merged);
    next.sort((a, b) => a.sectionIdx - b.sectionIdx || compare(a.start, b.start));
    if (save(next)) {
      window.getSelection()?.removeAllRanges();
      setSelection(undefined);
      notify('Highlight saved.');
    }
  }

  const current = useMemo(() => passages.filter(item => item.sectionIdx === sectionIdx), [passages, sectionIdx]);
  function render(text: string, block: number) {
    if (!current.length) return text;
    const parts = [];
    let cursor = 0;
    for (const { start, end } of current) {
      if (block < start.block || block > end.block) continue;
      const from = block === start.block ? start.offset : 0;
      const to = block === end.block ? end.offset : text.length;
      if (to <= from) continue;
      parts.push(text.slice(cursor, from), <mark key={from}>{text.slice(from, to)}</mark>);
      cursor = to;
    }
    return parts.length ? [...parts, text.slice(cursor)] : text;
  }

  return { passages, selecting: !!selection, add, render, remove: (item: Passage) => save(passages.filter(p => p !== item)) };
}

export function HighlightsList({ sections, highlights, onJump }: {
  sections: Section[];
  highlights: ReturnType<typeof useHighlights>;
  onJump: (sectionIdx: number, anchor: Point) => void;
}) {
  return <>
    <p className="muted">Select text in the book and choose Highlight. Passages are saved in this browser.</p>
    {highlights.passages.map(item => {
      const section = sections[item.sectionIdx];
      if (!section || !section.blocks[item.start.block] || !section.blocks[item.end.block]) return null;
      return <div key={`${item.sectionIdx}-${item.start.block}-${item.start.offset}`} className="passage-row">
        <button className="search-result" onClick={() => onJump(item.sectionIdx, item.start)}>
          <strong>{section.title || `Section ${item.sectionIdx + 1}`}</strong>
          <span dir="auto">{excerpt(section, item)}</span>
        </button>
        <button onClick={() => highlights.remove(item)}>Remove</button>
      </div>;
    })}
  </>;
}
