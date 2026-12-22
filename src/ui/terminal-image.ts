import chalk from 'chalk';

/** Draw each terminal cell as two pixels using ANSI truecolor or 256-color. */
export function terminalImageRows(data: Uint8Array, width: number, pixelHeight: number): string[] {
  const rows: string[] = [];
  for (let y = 0; y < pixelHeight; y += 2) {
    let line = '';
    for (let x = 0; x < width; x++) {
      const top = (y * width + x) * 4;
      const bottom = ((Math.min(y + 1, pixelHeight - 1)) * width + x) * 4;
      line += chalk.rgb(data[top]!, data[top + 1]!, data[top + 2]!)
        .bgRgb(data[bottom]!, data[bottom + 1]!, data[bottom + 2]!)('▀');
    }
    rows.push(line);
  }
  return rows;
}
