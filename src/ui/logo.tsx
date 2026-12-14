/**
 * BatHeader — the program's identity line: a wide-winged bat silhouette and
 * the BATREADER wordmark, centered, drawn from the active theme's palette.
 * The bat is a fixed pixel grid (symmetric; the center column is shared), so
 * it renders identically at any terminal width that fits it.
 */

import React from 'react';
import { Box, Text } from 'ink';
import { t, currentBg } from './theme.js';

/** Right-half spans per row, x measured from the center column outward;
 *  mirrored at render time. Ear tips → ears → head → upturned wing tips →
 *  wings sweeping down to the joined widest row → scalloped bottom edge
 *  (cusps hanging low, arcs rising between them) → the center V. */
const BAT_RIGHT: Array<Array<[number, number]>> = [
  [[2, 3]],                            // ear tips
  [[2, 4]],                            // ears
  [[0, 4]],                            // head
  [[0, 4], [23, 25]],                  // wing tips appear, high and out
  [[0, 4], [21, 26]],                  // wings grow toward the body
  [[0, 5], [15, 27]],                  // shoulder notches narrow
  [[0, 28]],                           // widest row — wings join the body
  [[0, 5], [17, 18], [25, 26]],        // scallop cusps under the wings
  [[0, 2], [15, 16]],                  // inner cusps + the center V
];
const HALF_W = 29;

/** The bat's rows as plain strings (uncolored), centered-ready. */
function batRows(): string[] {
  return BAT_RIGHT.map((spans) => {
    const line: string[] = Array.from({ length: HALF_W }, () => ' ');
    for (const [s, e] of spans) for (let x = s; x <= e; x++) line[x] = '█';
    const right = line.join('').padEnd(HALF_W, ' ').slice(0, HALF_W);
    const left = [...right.slice(1)].reverse().join('');
    return left + right;
  });
}

export const BAT_LOGO_WIDTH = HALF_W * 2 - 1;
export const BAT_LOGO_ROWS = BAT_RIGHT.length + 2; // bat + gap + wordmark

/** The header as styled one-line strings — the FloatingWindow composite
 *  needs the background as text, not as JSX. */
export function batHeaderRows(width: number): string[] {
  const bat = batRows();
  const wordmark = 'B A T R E A D E R';
  const indent = Math.max(0, Math.floor((width - BAT_LOGO_WIDTH) / 2));
  const markIndent = Math.max(0, Math.floor((BAT_LOGO_WIDTH - wordmark.length) / 2));
  const pad = ' '.repeat(indent);
  return [...bat.map((row) => pad + t.text(row)), `${pad}${' '.repeat(markIndent)}${t.label(wordmark)}`];
}

/** The full header: bat + wordmark, centered in `width` columns. */
export function BatHeader({ width }: { width: number }): React.ReactElement {
  return (
    <Box flexDirection="column" backgroundColor={currentBg()}>
      {batHeaderRows(width).map((row, i) => <Text key={i}>{row}</Text>)}
    </Box>
  );
}
