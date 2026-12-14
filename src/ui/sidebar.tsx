import React from 'react';
import { Text } from 'ink';
import { frameBottom, frameRow, frameTop } from './frame.js';
import { truncVisual, visualWidth } from '../util/text.js';
import { t } from './theme.js';
import { oneLine } from './shelf.js';

export interface SidebarEntry {
  sectionIdx: number;
  /** Last section this row covers (chapter / page range); defaults to
   *  sectionIdx itself. The active row covers the current position. */
  endSectionIdx?: number;
  title: string;
  /** 0 = chapter, 1 = sub-heading (rendered indented, no own progress). */
  level: number;
  /** 0-100 when this chapter has been opened before, null when untouched. */
  pct: number | null;
}

/** A row is "current" when the reading position falls inside its range. */
export function entryCovers(e: SidebarEntry, secIdx: number): boolean {
  return secIdx >= e.sectionIdx && secIdx <= (e.endSectionIdx ?? e.sectionIdx);
}

export function Sidebar({ title, right, entries, currentSectionIdx, width, rows, scroll }: {
  title: string;
  right?: string;
  entries: SidebarEntry[];
  currentSectionIdx: number;
  width: number;
  /** Row budget INSIDE the frame — the component renders exactly rows + 2 lines. */
  rows: number;
  scroll: number;
}): React.ReactElement {
  const inner = Math.max(1, width - 2);
  const start = Math.max(0, Math.min(scroll, Math.max(0, entries.length - rows)));
  const slice = entries.slice(start, start + rows);
  return (
    <>
      <Text>{frameTop({ title, right, width })}</Text>
      {slice.map((e, i) => {
        const indent = e.level > 0 ? '  ' : '';
        const current = entryCovers(e, currentSectionIdx);
        const marker = current ? '▸ ' : '  ';
        const pctTxt = e.pct === null ? '' : `${Math.round(e.pct)}%`;
        const titleCap = inner - 2 - indent.length - marker.length - (pctTxt ? pctTxt.length + 1 : 0);
        let row = `${indent}${marker}${truncVisual(oneLine(e.title), titleCap)}`;
        if (pctTxt) {
          const gap = Math.max(1, inner - 2 - visualWidth(row) - pctTxt.length);
          row += `${' '.repeat(gap)}${pctTxt}`;
        }
        return <Text key={`${start + i}:${e.sectionIdx}`}>{frameRow(row, width, current ? t.now : t.text)}</Text>;
      })}
      {entries.length === 0 && <Text>{frameRow('no chapter list in this document', width)}</Text>}
      {Array.from({ length: Math.max(0, rows - slice.length - (entries.length === 0 ? 1 : 0)) }, (_, i) => (
        <Text key={`empty:${i}`}>{frameRow('', width)}</Text>
      ))}
      <Text>{frameBottom(width)}</Text>
    </>
  );
}
