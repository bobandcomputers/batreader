/** Regression: scroll/chapter-flow around column resizes.
 *
 *  The designed behavior: arrow keys scroll lines inside a chunk and flow to
 *  the neighboring chunk at its edges. Widening the column used to expose a dead
 *  zone — presses that moved nothing visibly, then a sudden chapter hop.
 *  The tail page is now the flow anchor: one press after the chunk's last
 *  page is fully visible moves on; a one-screen chunk hops on the first press. */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { PassThrough, Writable } from 'node:stream';

/** Ink 8 writes incremental diffs — rebuild the terminal grid like an emulator. */
function reconstruct(raw: string, cols: number, rows: number): string[] {
  const screen: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '));
  let r = 0, c = 0, buf = '';
  const put = (s: string): void => {
    for (const ch of s) {
      if (ch === '\n') { r++; c = 0; if (r >= rows) { screen.shift(); screen.push(Array.from({ length: cols }, () => ' ')); r = rows - 1; } }
      else if (ch === '\r') c = 0;
      else if (ch !== '\b') { if (c < cols) screen[r][c] = ch; c++; }
    }
  };
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '\x1b') {
      const csi = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(raw.slice(i));
      if (csi) { if (buf) { put(buf); buf = ''; }
        const n = csi[1] && !csi[1].includes('?') ? parseInt(csi[1], 10) || 1 : 1;
        switch (csi[2]) {
          case 'A': r = Math.max(0, r - n); break;
          case 'B': r = Math.min(rows - 1, r + n); break;
          case 'C': c += n; break;
          case 'D': c = Math.max(0, c - n); break;
          case 'E': r = Math.min(rows - 1, r + n); c = 0; break;
          case 'G': c = Math.min(cols - 1, n - 1); break;
          case 'K': screen[r].fill(' ', csi[1] === '2' ? 0 : c); break;
          case 'J': for (const row of screen) row.fill(' '); r = 0; c = 0; break;
        }
        i += csi[0].length; continue; }
      i++; continue;
    }
    buf += ch; i++;
  }
  if (buf) put(buf);
  return screen.map((row) => row.join('').replace(/\s+$/g, ''));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface DocOpt { sections: Array<{ stableId: string; kind: 'implicit'; title?: string; blocks: string[] }> }

async function renderReader(keys: string[], opts: { cols?: number; rows?: number; gap?: number; doc?: DocOpt } = {}): Promise<string[]> {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bf-ui-state-'));
  process.env.BATREADER_STATE = stateDir;
  process.env.BATREADER_CACHE = path.join(stateDir, 'cache');
  const ink = await import('ink');
  const { Reader } = await import('../src/ui/reader.js');
  const para = 'A great whale rose from the deep while the crew shall watch the dark water close over it once more and the moon climbed higher over the restless sea.';
  const doc = {
    bookId: 'ui-book', format: 'txt' as const, meta: { title: 'UI Frames' }, toc: [], warnings: [],
    sections: [0, 1, 2].map((i) => ({
      stableId: `u:${i}`, kind: 'implicit' as const, title: `Chapter ${i}`,
      blocks: Array.from({ length: 60 }, (_, b) => `${para} block ${b} chapter ${i}.`),
    })),
    ...(opts.doc ?? {}),
  };
  const COLS = opts.cols ?? 120;
  const ROWS = opts.rows ?? 40;

  const chunks: string[] = [];
  const out = new Writable({ write(c: Buffer, _e, cb) { chunks.push(c.toString()); cb(); } }) as Writable & { isTTY?: boolean; columns?: number; rows?: number };
  out.isTTY = true;
  out.columns = COLS;
  out.rows = ROWS;
  const inp = new PassThrough() as unknown as NodeJS.ReadableStream & { write(s: string): void; isTTY?: boolean; setRawMode?: (v: boolean) => unknown };
  inp.isTTY = true;
  (inp as unknown as { setRawMode: (v: boolean) => unknown }).setRawMode = () => inp;
  (inp as unknown as { ref: () => void }).ref = () => {};
  (inp as unknown as { unref: () => void }).unref = () => {};
  const inst = ink.render(React.createElement(Reader, { doc, fingerprint: 'ui', onExit: () => {} }), {
    stdout: out as never, stdin: inp as never, exitOnCtrlC: false, patchConsole: false, interactive: true,
    incrementalRendering: true, alternateScreen: true,
  });
  const send = async (s: string, gap = opts.gap ?? 150): Promise<void> => { inp.write(s); await sleep(gap); };
  const screens: string[] = [];
  const snap = (): void => screens.push(reconstruct(chunks.join(''), COLS, ROWS).join('\n'));
  await sleep(400);
  snap();
  for (const k of keys) { await send(k); snap(); }
  await sleep(300);
  snap();
  await inst.unmount();
  await rm(stateDir, { recursive: true, force: true });
  return screens;
}

const chapterTag = (s: string): string => {
  const m = /Section (\d+)\/(\d+) ─╮/.exec(s);
  return m ? `${m[1]}/${m[2]}` : 'none';
};

/** Numbered paragraphs can wrap across two rows of the reading column. */
const visibleBlocks = (s: string): number[] =>
  [...s.replace(/[│\s]+/g, ' ').matchAll(/block (\d+) chapter \d/g)].map((m) => Number(m[1]));

test('baseline: down-arrows stay in chapter 1', async () => {
  const screens = await renderReader(['\x1b[B', '\x1b[B', '\x1b[B']);
  assert.equal(chapterTag(screens.at(-1)!), '1/3', screens.at(-1));
});

test('down-arrows after WIDENING stay in chapter', async () => {
  const screens = await renderReader(['\x1b[C', '\x1b[C', '\x1b[C', '\x1b[B', '\x1b[B', '\x1b[B']);
  assert.equal(chapterTag(screens.at(-1)!), '1/3', `got ${chapterTag(screens.at(-1)!)}`);
});

test('down-arrows after NARROWING stay in chapter', async () => {
  const screens = await renderReader(['\x1b[D', '\x1b[D', '\x1b[D', '\x1b[B', '\x1b[B', '\x1b[B']);
  assert.equal(chapterTag(screens.at(-1)!), '1/3', `got ${chapterTag(screens.at(-1)!)}`);
});

test('control: ">" still jumps chapters deliberately', async () => {
  const screens = await renderReader(['>']);
  assert.equal(chapterTag(screens.at(-1)!), '2/3', `got ${chapterTag(screens.at(-1)!)}`);
});

test('resize reflow keeps the reading position (same blocks visible)', async () => {
  const keys = ['\x1b[6~', '\x1b[6~', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[B', '\x1b[C', '\x1b[C', '\x1b[C'];
  const screens = await renderReader(keys);
  const before = visibleBlocks(screens[keys.length - 3]!);
  const after = visibleBlocks(screens.at(-1)!);
  assert.ok(after.some((b) => before.includes(b)), `position lost on resize: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
});

test('chapter hop happens right after the tail page is visible (no dead zone)', async () => {
  const doc: DocOpt = { sections: [0, 1].map(i => ({
    stableId: `tail:${i}`, kind: 'implicit', title: `Chapter ${i}`,
    blocks: Array.from({ length: 20 }, (_, b) => `block ${b} chapter ${i}`),
  })) };
  const screens = await renderReader(Array(7).fill('\x1b[B'), { doc });
  const tail = screens.findIndex(screen => screen.includes('100% of section'));
  assert.ok(tail > 0, screens.map(s => s.split('\n').slice(-3).join('\n')).join('\n'));
  assert.equal(chapterTag(screens[tail]!), '1/2');
  assert.match(screens[tail]!, /block 19 chapter 0/);
  assert.equal(chapterTag(screens[tail + 1]!), '2/2');
  assert.match(screens[tail + 1]!, /block 0 chapter 1/);
  for (let i = 1; i <= tail; i++) {
    assert.notEqual(visibleBlocks(screens[i]!)[0], visibleBlocks(screens[i - 1]!)[0], `press ${i} moved nothing visible`);
  }
});

test('one-screen chapter: the first down-arrow hops (nothing to scroll)', async () => {
  const para = 'A great whale rose from the deep while the crew shall watch the dark water close over it once more and the moon climbed higher over the restless sea.';
  const doc: DocOpt = {
    sections: [0, 1, 2].map((i) => ({
      stableId: `u:${i}`, kind: 'implicit' as const, title: `Chapter ${i}`,
      blocks: [`${para} one ${i}.`],
    })),
  };
  const screens = await renderReader(['\x1b[B'], { doc });
  assert.equal(chapterTag(screens.at(-1)!), '2/3', `got ${chapterTag(screens.at(-1)!)}`);
});
