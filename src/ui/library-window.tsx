import React from 'react';
import { Text, useIsScreenReaderEnabled } from 'ink';
import { stripVTControlCharacters } from 'node:util';
import { frameBottom, frameRow, frameTop } from './frame.js';
import { FloatingWindow } from './overlay.js';
import { truncVisual as fit } from '../util/text.js';
import { t } from './theme.js';

export function windowSize(cols: number, rows: number, preferred: number) {
  const width = Math.min(preferred, Math.max(5, cols - (cols >= 64 ? 12 : 4)));
  // Reserve a border above and below, one hint line and a glimpse of the shelf.
  const capacity = Math.max(1, rows - (rows >= 11 ? 7 : rows >= 6 ? 5 : 3));
  return { width, inner: width - 4, capacity };
}

interface WindowProps {
  bg: string[];
  cols: number;
  width: number;
  title: string;
  right?: string;
  lines: string[];
  footer: string;
}

export function LibraryWindow({ bg, cols, width, title, right, lines, footer }: WindowProps): React.ReactElement {
  if (useIsScreenReaderEnabled()) {
    const rows = [right ? `${title}, ${right}` : title, ...lines, footer].map(line => stripVTControlCharacters(line).replace(/^▸ /, 'Selected, ').trim());
    return <Text>{rows.join('\n')}</Text>;
  }
  const popup = [
    frameTop({ title, right, width }),
    ...lines.map(row => frameRow(row, width)),
    frameRow(footer, width),
    frameBottom(width),
  ];
  const top = Math.max(0, Math.floor((bg.length - popup.length) / 2));
  if (cols < 10 || bg.length < 4) {
    return <FloatingWindow bg={bg} cols={cols} popupWidth={cols} popupLeft={0} top={0}
      popup={[t.label(fit('Esc Back', cols))]} />;
  }
  return <FloatingWindow bg={bg} cols={cols} popup={popup} popupWidth={width}
    popupLeft={Math.floor((cols - width) / 2)} top={top} />;
}
