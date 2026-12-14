/**
 * FloatingWindow — a popup that reads as a window over the screen it opened
 * from, not a full-screen replacement: the background stays visible around
 * and behind it. Ink stacks siblings vertically and cannot overlap elements,
 * so the composite happens on raw styled strings: the background is an array
 * of full-width themed lines and the window is spliced into each covered row
 * with slice-ansi, which cuts (and re-opens)ANSI state at column boundaries.
 * Both layers must be pre-measured in columns — frame helpers and truncVisual
 * guarantee that — or the splice drifts and the frame borders jag.
 */

import React from 'react';
import { Box, Text } from 'ink';
import sliceAnsi from 'slice-ansi';
import { visualWidth } from '../util/text.js';
import { currentBg } from './theme.js';

/** Pad a styled line to exactly `cols` visible columns with plain spaces. */
export function padRow(row: string, cols: number): string {
  const vw = visualWidth(row);
  return vw >= cols ? row : row + ' '.repeat(cols - vw);
}

export interface FloatingWindowProps {
  /** Full-screen background, one padded string per terminal row. */
  bg: string[];
  /** Window content, top line first; every line exactly `popupWidth` wide. */
  popup: string[];
  popupWidth: number;
  /** Column where the window starts (centering is the caller's call). */
  popupLeft: number;
  /** Row where the window starts. */
  top: number;
  cols: number;
}

export function FloatingWindow({ bg, popup, popupWidth, popupLeft, top, cols }: FloatingWindowProps): React.ReactElement {
  const out: string[] = [];
  for (let y = 0; y < bg.length; y++) {
    let row = padRow(bg[y] ?? '', cols);
    const inWindow = y >= top && y < top + popup.length;
    if (inWindow) {
      // A cut through a double-width glyph omits that glyph. Leave its
      // visible half blank, otherwise the window or the right stub shifts.
      const leftPart = popupLeft > 0 ? padRow(sliceAnsi(row, 0, popupLeft), popupLeft) : '';
      const popupRow = popup[y - top] ?? '';
      const rightPart = sliceAnsi(row, popupLeft + popupWidth, cols);
      const gap = Math.max(0, cols - popupLeft - popupWidth - visualWidth(rightPart));
      row = leftPart + popupRow + ' '.repeat(gap) + rightPart;
    }
    out.push(row);
  }
  return (
    <Box flexDirection="column" width={cols} backgroundColor={currentBg()}>
      {out.map((row, i) => <Text key={i}>{row}</Text>)}
    </Box>
  );
}
