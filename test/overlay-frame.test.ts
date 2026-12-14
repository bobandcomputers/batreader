/** The FloatingWindow composite: a popup that stays a window — background
 *  visible around it, spliced column-exact so styled rows survive the cut. */
process.env.FORCE_COLOR = '3';

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { PassThrough, Writable } from 'node:stream';
import { FloatingWindow } from '../src/ui/overlay.js';

async function renderToText(node: React.ReactElement, cols: number, rows: number): Promise<string> {
  const chunks: string[] = [];
  const out = new Writable({ write(c, _e, cb) { chunks.push(c.toString()); cb(); } }) as unknown as NodeJS.WriteStream;
  out.isTTY = false; out.columns = cols; out.rows = rows;
  const inp = new PassThrough() as unknown as NodeJS.ReadStream;
  inp.isTTY = true;
  (inp as unknown as { setRawMode: () => void }).setRawMode = () =>inp;
  (inp as unknown as { ref: () => void }).ref = () => {};
  (inp as unknown as { unref: () => void }).unref = () => {};
  const ink = await import('ink');
  // interactive on a fake stream: each frame is written immediately, so the
  // pre-unmount output is the whole composite
  const inst = ink.render(node, { stdout: out as never, stdin: inp as never, exitOnCtrlC: false, patchConsole: false, interactive: true });
  await new Promise((r) => setTimeout(r, 300));
  inst.unmount();
  return chunks.join('').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
}

test('FloatingWindow splices the popup into covered rows, background stubs survive', async () => {
  const COLS = 80, ROWS = 20, PW = 40, LEFT = 20, TOP = 5;
  const bg: string[] = [];
  for (let i = 0; i < ROWS; i++) bg.push(`L${String(i).padStart(2, '0')}` + '.'.repeat(COLS - 3));
  const popup = [
    `╭${'─'.repeat(PW - 2)}╮`,
    ...Array.from({ length: 4 }, () => `│${' '.repeat(PW - 2)}│`),
    `╰${'─'.repeat(PW - 2)}╯`,
  ];
  const text = await renderToText(
    React.createElement(FloatingWindow, { bg, popup, popupWidth: PW, popupLeft: LEFT, top: TOP, cols: COLS }),
    COLS, ROWS,
  );
  const lines = text.split('\n');
  // the window's top edge shows the background it covers on both sides
  const topRow = lines.find((l) => l.includes('╭'));
  assert.ok(topRow, 'popup frame top missing');
  assert.match(topRow, new RegExp(`^L0${TOP}\\.{${LEFT - 3}}╭`), 'left background stub not preserved');
  assert.match(topRow, new RegExp(`╮\\.{${COLS - LEFT - PW}}$`), 'right background stub not preserved');
  // rows above and below the window are untouched background
  assert.ok(lines.some((l) => l.startsWith(`L${String(TOP - 1).padStart(2, "0")}`)), 'row above window disturbed');
  assert.ok(lines.some((l) => l.startsWith(`L12`)), 'row below window disturbed');
  // styled background text is not lost where the popup does not cover it
  const styled = [...bg];
  styled[TOP + 2] = `\x1b[32mL07-GREEN\x1b[39m` + '.'.repeat(COLS - 8);
  const text2 = await renderToText(
    React.createElement(FloatingWindow, { bg: styled, popup, popupWidth: PW, popupLeft: LEFT, top: TOP, cols: COLS }),
    COLS, ROWS,
  );
  const lines2 = text2.split('\n');
  const spliced = lines2.find((l) => l.includes('L07-GREEN'));
  assert.ok(spliced && spliced.includes('│'), 'styled background text lost at the splice');
});

test('FloatingWindow keeps the full row visible when the popup spans everything', async () => {
  const COLS = 60, ROWS = 8;
  const bg: string[] = Array.from({ length: ROWS }, (_, i) => `W${i}` + '.'.repeat(COLS - 2));
  const popup = [`╭${'─'.repeat(COLS - 2)}╮`, `╰${'─'.repeat(COLS - 2)}╯`];
  const text = await renderToText(
    React.createElement(FloatingWindow, { bg, popup, popupWidth: COLS, popupLeft: 0, top: 2, cols: COLS }),
    COLS, ROWS,
  );
  const lines = text.split('\n');
  const topRow = lines.find((l) => l.includes('╭'));
  assert.ok(topRow && topRow.trim().endsWith('╮'), `full-width window mangled: ${topRow}`);
});
