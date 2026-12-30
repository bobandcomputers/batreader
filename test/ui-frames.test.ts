/** Visual regression: render the REAL reader/list screens headlessly and
 *  assert the structural properties the eye depends on. */

// color output must exist for the highlight tracking in paint(); truecolor
// (3) before chalk is first imported (reader.js imports it inside renderReader)
process.env.FORCE_COLOR = '3';

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import React from 'react';
import { PassThrough, Writable } from 'node:stream';
import { layoutSection } from '../src/reader/layout.js';
import { visualWidth } from '../src/util/text.js';
import type { ReaderDocument } from '../src/reader/doc-model.js';
import { loadProgress, type ProgressRecord } from '../src/reader/persistence.js';

/**
 * Ink 8 writes INCREMENTAL diffs (cursor-up + partial lines), so the raw
 * stream is not a frame sequence. Reconstruct the terminal screen the way a
 * real emulator would — that reconstructed grid is what the eye sees and what
 * the assertions must run against.
 */
function paint(raw: string, cols: number, rows: number): { screen: string[][]; hl: boolean[][] } {
  const screen: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '));
  const hl: boolean[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
  let r = 0;
  let c = 0;
  let buf = '';
  // the reader's word cursor paints the watched word with the theme's text
  // color as its BACKGROUND (paper theme: text #2b2620 → SGR 48;2;43;38;32);
  // tracking that bg lets tests assert WHICH word is highlighted
  const HLBG = '43;38;32';
  let bg: string | null = null;
  const put = (s: string): void => {
    for (const ch of s) {
      if (ch === '\n') {
        r++; c = 0;
        if (r >= rows) { screen.shift(); screen.push(Array.from({ length: cols }, () => ' ')); hl.shift(); hl.push(Array.from({ length: cols }, () => false)); r = rows - 1; }
      } else if (ch === '\r') {
        c = 0;
      } else if (ch !== '\b') {
        const cells = ch.charCodeAt(0) < 128 ? 1 : visualWidth(ch);
        if (!cells && c > 0) screen[r][c - 1] += ch;
        if (cells && c < cols) { screen[r][c] = ch; hl[r][c] = bg === HLBG; }
        if (cells === 2 && c + 1 < cols) screen[r][c + 1] = '';
        c += cells;
      }
    }
  };
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '\x1b') {
      const csi = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(raw.slice(i));
      const osc = /^\x1b\][^\x1b]*\x1b\\/.exec(raw.slice(i));
      if (osc) { if (buf) { put(buf); buf = ''; } i += osc[0].length; continue; }
      if (csi) {
        if (buf) { put(buf); buf = ''; }
        if (csi[2] === 'm') {
          const p = csi[1] ?? '';
          if (p.startsWith('48;2;')) bg = p.slice(5); // truecolor background
          else if (p === '0' || p === '49' || p === '') bg = null;
        }
        const n = csi[1] && !csi[1].includes('?') ? parseInt(csi[1], 10) || 1 : 1;
        switch (csi[2]) {
          case 'A': r = Math.max(0, r - n); break;
          case 'B': r = Math.min(rows - 1, r + n); break;
          case 'C': c += n; break;
          case 'D': c = Math.max(0, c - n); break;
          // Incremental rendering skips unchanged rows and preserves matching prefixes.
          case 'E': r = Math.min(rows - 1, r + n); c = 0; break;
          case 'G': c = Math.min(cols - 1, n - 1); break;
          case 'K': {
            const start = csi[1] === '2' ? 0 : c;
            screen[r].fill(' ', start);
            hl[r].fill(false, start);
            break;
          }
          case 'J': for (const row of screen) row.fill(' '); for (const row of hl) row.fill(false); r = 0; c = 0; break;
        }
        i += csi[0].length;
        continue;
      }
      i++; continue;
    }
    buf += ch; i++;
  }
  if (buf) put(buf);
  return { screen, hl };
}

/** Highlighted word runs (row + text) in the reconstructed screen, reading
 *  column only — the panel draws its own selected rows with the same style. */
function highlightedRuns(raw: string, cols: number, rows: number, maxCol = Math.floor(cols / 2)): { row: number; text: string }[] {
  const { screen, hl } = paint(raw, cols, rows);
  const out: { row: number; text: string }[] = [];
  for (let r = 0; r < rows; r++) {
    let run = '';
    for (let c = 0; c < maxCol; c++) {
      if (hl[r][c]) run += screen[r][c];
      else { if (run.trim()) out.push({ row: r, text: run }); run = ''; }
    }
    if (run.trim()) out.push({ row: r, text: run });
  }
  return out;
}

function reconstruct(raw: string, cols: number, rows: number): string[] {
  return paint(raw, cols, rows).screen.map((row) => row.join('').replace(/\s+$/g, ''));
}

// seeds applied per session: dict entry, farsi cache, reader prefs
let lastStateDir = '';
// raw escape stream at the last snapshot — highlight assertions parse the SGR
// background runs, which the reconstructed plain-text screens have already lost
let lastRaw = '';
interface Seeds {
  dictEntry?: { word: string; entry: unknown };
  farsi?: { word: string; text: string; others?: string };
  prefs?: Record<string, unknown>;
  progress?: (sectionId: string) => Pick<ProgressRecord, 'location' | 'prefs' | 'bookmarks'>;
}

const COLS = 100, ROWS = 40;

function fakeStreams(): { out: WritableLike; in: NodeJS.ReadableStream } {
  const chunks: string[] = [];
  const out = new Writable({ write(c: Buffer, _e, cb) { chunks.push(c.toString()); cb(); } }) as WritableLike;
  out.chunks = chunks;
  // Ink only suppresses the trailing newline on a full-height TTY frame.
  out.isTTY = true;
  const inp = new PassThrough() as unknown as NodeJS.ReadableStream & { write(s: string): unknown; isTTY?: boolean; setRawMode?: () => unknown; ref?: () => void; unref?: () => void };
  inp.isTTY = true;
  (inp as unknown as { setRawMode: () => unknown }).setRawMode = () => inp;
  (inp as unknown as { ref: () => void }).ref = () => {};
  (inp as unknown as { unref: () => void }).unref = () => {};
  return { out, in: inp };
}

interface WritableLike {
  chunks: string[];
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(c: Buffer, e?: string, cb?: () => void): void;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const tempDirs: string[] = [];
async function freshState(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'batreader-ui-'));
  tempDirs.push(dir);
  process.env.BATREADER_STATE = dir;
  process.env.BATREADER_CACHE = path.join(dir, 'cache');
  return dir;
}
test.after(async () => {
  await Promise.all(tempDirs.map(dir => rm(dir, { recursive: true, force: true })));
});

/** Render the Reader in a FRESH state/cache dir, press keys, return reconstructed screens.
 *  `keys` may include raw mouse bytes (SGR sequences) — they go through the real
 *  mouse router so the test exercises exactly the production input path. */
type ReaderInput = string | ((screen: string) => string);

async function renderReader(keys: ReaderInput[], opts: {
  cols?: number; rows?: number; seeds?: Seeds;
  sidebarOpen?: boolean;
  screenReader?: boolean;
  lastSectionIdx?: number;
  doc?: Partial<ReaderDocument>;
} = {}): Promise<string[]> {
  const stateDir = await freshState();
  const cacheDirU = process.env.BATREADER_CACHE!;
  lastStateDir = stateDir;
  if (opts.seeds?.dictEntry) {
    await mkdir(path.join(cacheDirU, 'dict'), { recursive: true });
    await writeFile(path.join(cacheDirU, 'dict', `${opts.seeds.dictEntry.word}.json`), JSON.stringify({ entry: opts.seeds.dictEntry.entry, savedAt: Date.now(), remote: false }));
  }
  if (opts.seeds?.farsi) {
    await mkdir(path.join(cacheDirU, 'dict', 'fa'), { recursive: true });
    await writeFile(path.join(cacheDirU, 'dict', 'fa', `${opts.seeds.farsi.word}.json`), JSON.stringify({ t: { text: opts.seeds.farsi.text, others: opts.seeds.farsi.others }, savedAt: Date.now() }));
  }
  if (opts.seeds?.prefs) {
    await writeFile(path.join(stateDir, 'prefs.json'), JSON.stringify(opts.seeds.prefs));
  }
  const ink = await import('ink');
  const { Reader } = await import('../src/ui/reader.js');
  const { mouseRouter } = await import('../src/ui/mouse.js');
  const baseDoc = {
    bookId: 'ui-book', format: 'txt' as const, meta: { title: 'UI Frames' }, toc: [], warnings: [],
    sections: [{ stableId: 'u:0', kind: 'implicit' as const, blocks: [
      'A great whale rose from the deep while the crew shall watch the dark water close over it once more.',
    ] }],
  };
  const doc = { ...baseDoc, ...opts.doc };
  if (opts.seeds?.progress) {
    await writeFile(path.join(stateDir, 'progress.json'), JSON.stringify({
      [doc.bookId]: { bookId: doc.bookId, format: doc.format, fingerprint: 'ui', updatedAt: Date.now(), bookmarks: [], ...opts.seeds.progress(doc.sections[0]!.stableId) },
    }));
  }
  const { out, in: inp } = fakeStreams();
  (out as unknown as { columns: number }).columns = opts.cols ?? COLS;
  (out as unknown as { rows: number }).rows = opts.rows ?? ROWS;
  const mouse = mouseRouter(inp as never, out as never);
  const inst = ink.render(React.createElement(Reader, { doc, fingerprint: 'ui', lastSectionIdx: opts.lastSectionIdx, onExit: () => {}, initialSidebarOpen: opts.sidebarOpen ?? true }), {
    stdout: out as never, stdin: mouse.stdin as never, exitOnCtrlC: false, patchConsole: false,
    // interactive on a fake stream: Ink writes each frame immediately, so
    // per-key snapshots are possible (non-interactive buffers until unmount)
    interactive: true, incrementalRendering: true, alternateScreen: true, isScreenReaderEnabled: opts.screenReader,
  });
  const send = async (s: string, gap = 130): Promise<void> => { (inp as unknown as { write(s: string): void }).write(s); await sleep(gap); };
  const screens: string[] = [];
  const snap = (): void => { lastRaw = out.chunks.join(''); screens.push(reconstruct(lastRaw, opts.cols ?? COLS, opts.rows ?? ROWS).join('\n')); };
  try {
    await sleep(400);
    snap();
    for (const k of keys) { await send(typeof k === 'string' ? k : k(last(screens))); snap(); }
    await sleep(300);
    snap();
    return screens;
  } finally {
    await inst.unmount();
    mouse.destroy();
  }
}

/** SGR mouse press at 0-based terminal coordinates (the router emits 0-based). */
const clickAt = (x: number, y: number): string => `\x1b[<0;${x + 1};${y + 1}M`;
/** Find the target in the painted terminal, independently of reader layout math. */
function clickText(text: string, offset = 0, side: 'first' | 'last' = 'first') {
  return (screen: string): string => {
    const lines = screen.split('\n');
    const row = side === 'first' ? lines.findIndex(line => line.includes(text)) : lines.findLastIndex(line => line.includes(text));
    assert.ok(row >= 0, `Missing click target ${text}\n${screen}`);
    const line = lines[row]!;
    const index = side === 'first' ? line.indexOf(text) : line.lastIndexOf(text);
    return clickAt(visualWidth(line.slice(0, index)) + offset, row);
  };
}
const wheelDown = (): string => '\x1b[<65;50;5M'; // column beyond the sidebar → scrolls the text
const wheelAt = (x: number, y: number, down = true): string => `\x1b[<${down ? 65 : 64};${x + 1};${y + 1}M`;

const last = (screens: string[]): string => screens[screens.length - 1] ?? '';

test('library: navigate shelves and sort without losing the selected book or its position', async (ctx) => {
  const state = await freshState();
  const { Library } = await import('../src/ui/library.js');
  const { render } = await import('ink');
  const titles = ['Delta', 'Atlas', 'Orchard', 'Journey', 'Forest', 'Beach'];
  const books = titles.map((title, i) => ({
    bookId: title, title, author: i === 1 ? 'Zoe' : 'Anne', url: `/books/${title}.txt`,
    format: 'txt', sections: 4, sizeBytes: 4000, addedAt: 1, lastOpenedAt: 10 - i,
  }));
  await writeFile(path.join(state, 'library.json'), JSON.stringify(Object.fromEntries(books.map(b => [b.bookId, b]))));
  const { saveProgress } = await import('../src/reader/persistence.js');
  saveProgress({
    bookId: 'Atlas', format: 'txt', fingerprint: 'ui', updatedAt: Date.now(),
    location: { sectionIdx: 1, sectionId: 'chapter', lineOff: 20 },
    sections: { chapter: { lines: 80, maxLine: 60 } },
  });
  const { out, in: inp } = fakeStreams();
  out.columns = 80;
  out.rows = 24;
  const opened: string[] = [];
  const inst = render(React.createElement(Library, {
    onRead: book => opened.push(book.bookId), onExit: () => assert.fail('unexpected exit'),
  }), { stdout: out as never, stdin: inp as never, exitOnCtrlC: false, patchConsole: false, interactive: true, incrementalRendering: true, alternateScreen: true });
  ctx.after(() => inst.unmount());
  const screen = () => reconstruct(out.chunks.join(''), out.columns!, out.rows!).join('\n');
  const key = async (input: string) => {
    (inp as PassThrough).write(input);
    await sleep(80);
    return screen();
  };
  await sleep(300);
  assert.match(screen(), /▸ Delta\s+Atlas\s+Orchard\s+Journey/);
  assert.match(await key('\x1b[C'), /31%.*Section 2 of 4/);
  assert.match(await key('\x1b[B'), /▸ Beach/);
  assert.match(await key('\x1b[A'), /▸ Atlas/);
  const help = await key('?');
  assert.match(help, /My library/);
  assert.match(help, /╭─ ALL LIBRARY KEYS/);
  assert.match(help, /Enter Resume/);
  assert.match(await key('\x1b[6~'), /Preview themes/);
  assert.doesNotMatch(await key('?'), /ALL LIBRARY KEYS/);
  const list = await key('v');
  assert.match(list, /▸ Atlas.*Zoe.*TXT.*31%/);
  assert.doesNotMatch(list, /▀/);
  const byTitle = await key('r');
  assert.match(byTitle, /r Title/);
  assert.ok(byTitle.indexOf('▸ Atlas') < byTitle.indexOf('Beach'));
  const byAuthor = await key('r');
  assert.match(byAuthor, /r Author/);
  assert.ok(byAuthor.indexOf('▸ Atlas') > byAuthor.indexOf('Orchard'));
  assert.match(await key('v'), /▸ Atlas/);
  assert.match(await key('r'), /▸ Atlas/);
  await key('\r');
  assert.deepEqual(opened, ['Atlas']);
});

test('screen reader: announce selection, position and active dialog without artwork or borders', async ctx => {
  const state = await freshState();
  const { Library } = await import('../src/ui/library.js');
  const { render } = await import('ink');
  const sample = { author: 'Anne', format: 'epub', sections: 4, sizeBytes: 250, addedAt: 1 };
  await writeFile(path.join(state, 'library.json'), JSON.stringify({
    a: { ...sample, bookId: 'a', url: '/books/Atlas.epub', lastOpenedAt: 2 },
    b: { ...sample, bookId: 'b', url: '/books/Forest.epub', lastOpenedAt: 1, lastSectionIdx: 2 },
  }));
  const { out, in: inp } = fakeStreams();
  out.columns = 80;
  out.rows = 24;
  const inst = render(React.createElement(Library, { onRead: () => {}, onExit: () => {} }), {
    stdout: out as never, stdin: inp as never, exitOnCtrlC: false, patchConsole: false, interactive: true, isScreenReaderEnabled: true,
  });
  ctx.after(() => inst.unmount());
  const screen = () => reconstruct(out.chunks.join(''), 80, 24).join('\n');
  await sleep(250);
  assert.match(screen(), /Selected, Atlas by Anne, EPUB, Unread/);
  (inp as PassThrough).write('\t');
  await sleep(80);
  assert.match(screen(), /Selected, Forest by Anne, EPUB, 50%, section 3 of 4/);
  assert.doesNotMatch(screen(), /[▀█─▸]|v Shelf/);
  (inp as PassThrough).write('?');
  await sleep(80);
  assert.match(screen(), /ALL LIBRARY KEYS/);
  assert.doesNotMatch(screen(), /Forest|Atlas|[╭╮│]/);
});

test('section-only resume: a scanned section keeps its page numbers and OCR action inside the reader frame', async () => {
  const screens = await renderReader(['?', '?', '>'], {
    sidebarOpen: false, cols: 44, rows: 14, lastSectionIdx: 1,
    doc: { format: 'pdf', needsOcr: true, meta: { title: 'Field Guide' }, sections: [
      { stableId: 'p1', kind: 'implicit', page: 1, blocks: ['Preface'] },
      { stableId: 'p2', kind: 'implicit', page: 2, pageEnd: 3, blocks: [] },
      { stableId: 'p4', kind: 'implicit', page: 4, blocks: ['Appendix'] },
    ] },
  });
  assert.match(screens[0]!, /╭─ Field Guide ─+ 2\/3 ─╮/);
  assert.match(screens[0]!, /│ +No readable text on pages 2–3\. *│/);
  assert.match(screens[0]!, /│ +Press O to run OCR on this PDF\. *│/);
  assert.match(screens[1]!, /│.*╭─ READER SHORTCUTS.*╮.*│/);
  assert.match(screens[1]!, /Esc\/\? Close/);
  assert.equal(screens[2], screens[0]);
  assert.match(last(screens), /Appendix/);
  assert.doesNotMatch(last(screens), /Press O/);
  for (const screen of screens) assert.match(screen.split('\n')[11]!, /╰─+╯/);
});

test('a detailed location without a section ID wins over the library index and opens at its saved line', async () => {
  const screens = await renderReader([], {
    sidebarOpen: false, lastSectionIdx: 1, cols: 80, rows: 24,
    doc: { sections: [
      { stableId: 'a', kind: 'implicit', blocks: ['First'] },
      { stableId: 'b', kind: 'implicit', blocks: ['Stale'] },
      { stableId: 'c', kind: 'implicit', blocks: Array.from({ length: 60 }, (_, i) => `Paragraph ${i}`) },
    ] },
    seeds: { progress: () => ({ location: { sectionIdx: 2, lineOff: 60 }, prefs: { columnFrac: 0.35 } }) },
  });
  assert.match(last(screens), /╭─ UI Frames ─+ Section 3\/3 ─╮\s*│ +│\s*│ +Paragraph 30 +│/);
  assert.match(last(screens), /Book +━+─+ 83%/);
});

test('reader frame: the title sits above the page, progress and commands below it', async () => {
  const screens = await renderReader([], { sidebarOpen: false, cols: 80, rows: 24 });
  const final = last(screens);
  const rows = final.split('\n');
  assert.match(rows[0]!, /BATREADER +TXT .*M Bookmark .*q Close/);
  assert.match(rows[1]!, /╭─ UI Frames ─+ Section 1\/1 ─╮/);
  assert.match(rows[21]!, /╰─+╯/);
  assert.match(rows[22]!, /Book +─{10,} 0%/);
  assert.match(rows[23]!, /Space .*\? Help$/);
  assert.doesNotMatch(rows[23]!, /UI Frames/);
});

test('focus gives the page extra rows, keeps help floating and restores the same passage', async () => {
  const screens = await renderReader(['z', '?', '?', 'z'], {
    sidebarOpen: false, cols: 80, rows: 24,
    doc: { sections: [{ stableId: 'focus', kind: 'implicit', blocks: Array.from({ length: 40 }, (_, i) => `Paragraph ${i}`) }] },
    seeds: { progress: () => ({ location: { sectionIdx: 0, lineOff: 20 } }) },
  });
  assert.match(screens[1]!, /╭─ UI Frames ─+ 25% ─╮/);
  assert.doesNotMatch(screens[1]!, /BATREADER|Space Page/);
  assert.match(screens[1]!, /Paragraph 10/);
  assert.match(screens[1]!, /Paragraph 19/);
  assert.doesNotMatch(screens[0]!, /Paragraph 19/);
  assert.match(screens[2]!, /│.*╭─ READER SHORTCUTS.*╮.*│/);
  assert.equal(screens[3], screens[1]);
  assert.equal(last(screens), screens[0]);
});

test('a saved location and bookmark both return to the same paragraph on a narrower terminal', async () => {
  const section = { stableId: 'seaside', kind: 'implicit' as const, blocks: Array.from({ length: 45 }, (_, i) =>
    `Passage ${i}. The sea was calm and the gulls circled the boat.`) };
  const doc = { sections: [section] };
  const wide = await renderReader(['M', 'q'], {
    doc, sidebarOpen: false, cols: 110, rows: 24,
    seeds: { progress: () => ({ location: { sectionIdx: 0, lineOff: 50 } }) },
  });
  assert.match(wide[0]!, /Lines 51–/);
  assert.match(wide[0]!, /Passage 25\./);
  const saved = await loadProgress('ui-book');
  assert.ok(saved?.location.textWidth);
  assert.equal(saved.bookmarks?.[0]?.textWidth, saved.location.textWidth);
  const narrow = await renderReader(['g', "'", '\r', 'M'], {
    doc, sidebarOpen: false, cols: 44, rows: 14, seeds: { progress: () => saved },
  });
  assert.match(narrow[0]!.split('\n')[1]!, /Passage 25\./);
  assert.match(narrow[1]!, /Passage 0\./);
  assert.match(narrow[2]!, /▸ Passage 25\./);
  assert.match(narrow[3]!.split('\n')[1]!, /Passage 25\./);
  assert.match(last(narrow), /Already bookmarked\./);
});

test('find keeps the active match highlighted after reflow, then Esc clears it in place', async () => {
  const blocks = Array.from({ length: 60 }, (_, i) => i === 12 || i === 40
    ? `Lantern ${i} shone brightly.` : 'The waves had grown louder as we walked down the pier at dusk.');
  const options = { sidebarOpen: false, cols: 100, rows: 24, doc: { sections: [{ stableId: 'search', kind: 'implicit' as const, blocks }] } };
  const screens = await renderReader(['/', 'lantern', '\r', 'n', '[', ']'], options);
  assert.match(screens[3]!, /1\/2 +· +“lantern”/);
  for (const screen of screens.slice(4)) {
    assert.match(screen, /2\/2 +· +“lantern”/);
    assert.match(screen, /Lantern 40/);
  }
  assert.ok(highlightedRuns(lastRaw, 100, 24, 100).some(run => run.text === 'Lantern'));
  const cleared = last(await renderReader(['/', 'lantern', '\r', 'N', '\x1b'], options));
  assert.match(cleared, /Lantern 40/);
  assert.match(cleared, /Space Page/);
  assert.doesNotMatch(cleared, /Esc Clear/);
  assert.ok(!highlightedRuns(lastRaw, 100, 24, 100).some(run => run.text === 'Lantern'));
});

test('screen reader announces book, selection and active dialog without the page border', async () => {
  const screens = await renderReader(['w', 'wh', '\x1b', '\x1b', 'c', '?'], {
    screenReader: true, doc: { meta: { title: 'At Sea', author: 'Jo Green' } },
  });
  assert.match(screens[0]!, /At Sea, Jo Green, Section 1 of 1, 0% of book/);
  assert.match(screens[2]!, /Selected, whale/);
  assert.match(screens[5]!, /TABLE OF CONTENTS[\s\S]*Selected, Part 1/);
  assert.match(last(screens), /READER SHORTCUTS/);
  assert.doesNotMatch(last(screens), /A great whale/);
  for (const screen of screens) assert.doesNotMatch(screen, /[╭│╰▸━─]/);
});

test('narrow reader pickers leave the title, selection, actions and progress visible', async () => {
  const screens = await renderReader(['T', '\x1b', 'F', '\x1b', 't', 'j', '\r'], {
    cols: 44, rows: 14, sidebarOpen: false,
    doc: {
      toc: [{ title: 'Arrival at the lighthouse', sectionIdx: 0 }, { title: 'Home', sectionIdx: 1 }],
      sections: [
        { stableId: 'first', kind: 'chapter', blocks: ['The sea was still.'] },
        { stableId: 'second', kind: 'chapter', blocks: ['We left at dawn.'] },
      ],
    },
  });
  for (const index of [1, 3, 5]) {
    const rows = screens[index]!.split('\n');
    assert.match(rows[0]!, /╭─ UI Frames ─+ 1\/2 ─╮/);
    assert.match(screens[index]!, /│.*│ .*Esc (?:Back|Revert).*│.*│/);
    assert.match(rows[11]!, /╰─+╯/);
    assert.match(rows[12]!, /─+ 0%/);
  }
  assert.match(screens[1]!, /Enter Save/);
  assert.match(screens[3]!, /╭─ FONT/);
  assert.match(screens[5]!, /▸ Arrival at the lighthouse/);
  assert.match(screens[6]!, /▸ Home/);
  assert.match(last(screens), /We left at dawn/);
});

test('reader grid: chapter sidebar with current marker and per-chapter progress', async () => {
  const screens = await renderReader([], {
    doc: {
      meta: { title: 'Moby' },
      toc: [{ title: 'Loomings', sectionIdx: 0 }, { title: 'The Carpet-Bag', sectionIdx: 1 }],
      sections: [
        { stableId: 'u:0', kind: 'chapter', title: 'Loomings', blocks: ['first chapter text'] },
        { stableId: 'u:1', kind: 'chapter', title: 'The Carpet-Bag', blocks: ['second chapter text'] },
      ],
    },
  });
  const final = last(screens);
  assert.match(final, /╭─ Moby/); // sidebar frame titled with the book
  assert.match(final, /▸ Loomings +100%/);
  assert.match(final, /The Carpet-Bag/);
  assert.match(final, /╭─ Loomings ─+ Section 1\/2/);
});

test('reader frame: [ ] round trip returns to the same column width', async () => {
  const frameWidth = (screen: string): number => {
    const frames = [...screen.matchAll(/╰─+╯/g)].map((m) => m[0].length);
    return Math.max(...frames, 0);
  };
  const screens = await renderReader([']', ']', '[', '['], { sidebarOpen: false });
  const before = frameWidth(screens[0]!);
  const widened = frameWidth(screens[1]!);
  const back = frameWidth(last(screens));
  assert.ok(widened > before, `] must widen (${before} → ${widened})`);
  assert.equal(back, before, `[ ] round trip must return to the same width (${back} vs ${before})`);
});

test('word-select typeahead: letters never fire commands, ⏎ translates', async () => {
  const screens = await renderReader(['w', 's', 'h', 'a', 'l', 'l', '\r'], {
    seeds: { dictEntry: { word: 'shall', entry: { headword: 'shall', lemma: 'shall', senses: [{ pos: 'verb', definition: 'expresses resolve.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(screens[6]!, /Word +shall▌ +1 found/);
  assert.match(last(screens), /expresses resolve\./);
  assert.ok(highlightedRuns(lastRaw, COLS, ROWS, COLS).some(run => run.text === 'shall'));
  const vocab = await import('node:fs/promises').then((m) => m.readdir(lastStateDir).catch(() => []));
  assert.ok(!vocab.includes('vocabulary.json'), 'typing letters must not save to vocabulary');
});

test('word selection accepts a q prefix and quick-save keeps the local definition', async () => {
  const screens = await renderReader(['w', 'q', 'u', '\x1b', 'l', 'i', 'S', '\x1b', 'V'], {
    sidebarOpen: false, doc: { sections: [{ stableId: 'quay', kind: 'implicit', blocks: ['A quiet light shone across the bay.'] }] },
  });
  assert.match(screens[3]!, /Word +qu▌ +1 found/);
  assert.match(screens[6]!, /Word +li▌ +1 found/);
  assert.match(screens[7]!, /Saved “light”/);
  assert.match(last(screens), /▸ light +· +brightness that lets us see/);
});

test('P and p find the same phrase over a line break, and save it with the original sentence', async () => {
  const sentence = 'After the long journey, they never gave up hope.';
  const screens = await renderReader(['w', 'gav', 'P', 's', '\x1b', '\r', 'p', 's'], {
    cols: 46, rows: 20, sidebarOpen: false,
    doc: { sections: [{ stableId: 'journey', kind: 'implicit', blocks: [sentence] }] },
  });
  assert.match(screens[0]!, /never gave +│\n +│ +up hope/);
  assert.match(screens[3]!, /phrasal verb[\s\S]*to stop trying/);
  assert.match(screens[6]!, /give up/);
  assert.match(screens[7]!, /phrasal verb[\s\S]*to stop trying/);
  const { loadVocabulary } = await import('../src/dict/notebook.js');
  const entries = await loadVocabulary();
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.word, 'give up');
  assert.equal(entries[0]?.sentence, sentence);
});

test('dictionary follows the selected plural sense, saves the base word in context, and returns to the same sense', async () => {
  const sentence = 'Two men crossed the street.';
  const screens = await renderReader([clickText('men'), '.', '\r', 's', '\x1b', clickText('Look up'), clickText('Back to')], {
    sidebarOpen: false, doc: { sections: [{ stableId: 'street', kind: 'implicit', blocks: [sentence] }] },
    seeds: { dictEntry: { word: 'men', entry: { headword: 'men', lemma: 'men', sources: ['fixture'], fetchedAt: 0,
      senses: [{ definition: 'People.' }, { definition: 'Plural of man.' }] } } },
  });
  assert.match(screens[1]!, /a +Listen/);
  assert.doesNotMatch(screens[1]!, /Look up “man”/);
  assert.match(screens[2]!, /Enter +Look up “man”/);
  assert.match(screens[3]!, /an adult male human/);
  assert.match(screens[5]!, /sense 2\/2/);
  assert.match(screens[6]!, /Back to “men”/);
  assert.match(last(screens), /Plural of man/);
  const { loadVocabulary } = await import('../src/dict/notebook.js');
  const [saved] = await loadVocabulary();
  assert.equal(saved?.word, 'man');
  assert.equal(saved?.sentence, sentence);
  assert.match(saved!.definition, /adult male/);
});

test('narrow dictionary supports clicking the base word and going back', async () => {
  const screens = await renderReader([clickText('women'), clickText('Look up'), clickText('Back to')], {
    cols: 49, rows: 22, sidebarOpen: false,
    doc: { sections: [{ stableId: 'shore', kind: 'implicit', blocks: ['Two women walked along the shore.'] }] },
  });
  assert.match(screens[2]!, /an adult female human/);
  assert.match(last(screens), /plural of “woman”/);
});

test('persian block: seeded fa cache renders in the lookup panel (F toggle + prefs persist)', async () => {
  const screens = await renderReader(['w', 'w', 'h', 'a', '\r', 'F', 'F'], {
    seeds: {
      dictEntry: { word: 'whale', entry: { headword: 'whale', lemma: 'whale', senses: [{ pos: 'noun', definition: 'a very large marine mammal.' }], sources: ['seed'], fetchedAt: Date.now() } },
      farsi: { word: 'whale', text: 'نهنگ، بال، بالن، وال، قیطس', others: 'وال شکار کردن' },
      prefs: { farsi: true },
    },
  });
  assert.match(last(screens), /DICTIONARY/);
  assert.match(screens[5]!, /FA · نهنگ/);
  assert.doesNotMatch(screens[6]!, /FA · نهنگ/);
  assert.match(last(screens), /FA · نهنگ/);
  const { loadPrefs } = await import('../src/reader/prefs.js');
  assert.equal((await loadPrefs()).farsi, true);
});

test('status line: mode hints swap per mode (read vs word-select)', async () => {
  const read = last(await renderReader([], { cols: 190 }));
  for (const hint of ['z Focus', 'c Hide', 'w Word', '/ Find', 't Contents', 'T Theme', 'S Auto-scroll']) {
    assert.ok(read.includes(hint), `Missing ${hint}\n${read}`);
  }
  const word = last(await renderReader(['w'], { cols: 190 }));
  assert.match(word, /Enter Translate .*←→ Word .*Esc Back/);
  assert.doesNotMatch(word, /S Auto-scroll/);
});

test('speed reading can pause, step across chapters and return to the current section', async () => {
  const screens = await renderReader(['R', ' ', '\x1b[C', '\x1b[A', '\x1b'], {
    sidebarOpen: false, cols: 80, rows: 24, seeds: { prefs: { wpm: 100 } },
    doc: { sections: [
      { stableId: 'one', kind: 'implicit', blocks: ['Dusk.'] },
      { stableId: 'two', kind: 'implicit', blocks: ['Dawn arrived at last.'] },
    ] },
  });
  assert.match(screens[1]!, /100 wpm +· +Playing/);
  assert.match(screens[2]!, /Space Play/);
  assert.match(screens[3]!, /Section 2\/2/);
  assert.match(screens[3]!, /Dawn arrived at last/);
  assert.match(screens[4]!, /125 wpm +· +Paused .*50%/);
  assert.match(last(screens), /Section 2\/2[\s\S]*Dawn arrived at last/);
  assert.doesNotMatch(last(screens), /wpm/);
});

test('auto-scroll shows the current speed, remembers changes and pauses on Space', async () => {
  const screens = await renderReader(['S', '\x1b[A', ' '], {
    sidebarOpen: false, cols: 80, rows: 24,
    doc: { sections: [{ stableId: 'scroll', kind: 'implicit', blocks: Array.from({ length: 100 }, (_, i) => `Line ${i}`) }] },
  });
  assert.match(screens[1]!, /Auto-scroll +· +6 lines\/s/);
  assert.match(screens[2]!, /7 lines\/s/);
  assert.match(last(screens), /paused at 7 lines\/s/);
  assert.equal(screens[3], last(screens));
  const { loadPrefs } = await import('../src/reader/prefs.js');
  assert.equal((await loadPrefs()).scrollLps, 7);
});

test('narrow dictionary floats over the page, and a saved word keeps its definition and note', async () => {
  const screens = await renderReader([clickText('whale'), 's', '\x1b', '\x1b', 'V', 'n', 'Why', '?', '\r', '\r', '\x1b'], {
    cols: 44, rows: 14, sidebarOpen: false,
    seeds: { dictEntry: { word: 'whale', entry: { headword: 'whale', lemma: 'whale', senses: [{ pos: 'noun', definition: 'A marine mammal.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(screens[1]!, /│.*╭─ DICTIONARY.*╮.*│/);
  assert.match(screens[1]!, /A marine mammal\./);
  assert.match(screens[5]!, /▸ whale +· +A marine mammal\./);
  assert.match(screens[8]!, /Why\?▌/);
  assert.match(screens[10]!, /VOCABULARY[\s\S]*A marine mammal\./);
  assert.equal(last(screens), screens[0]);
  const { loadVocabulary } = await import('../src/dict/notebook.js');
  const [entry] = await loadVocabulary();
  assert.equal(entry?.note, 'Why?');
  assert.match(entry?.sentence ?? '', /^A great whale/);
});

test('mouse: click on a word opens the dictionary panel for it', async () => {
  const screens = await renderReader([clickText('watch', 2)], {
    seeds: { dictEntry: { word: 'watch', entry: { headword: 'watch', lemma: 'watch', senses: [{ pos: 'noun', definition: 'a small timepiece carried on the person.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(last(screens), /DICTIONARY/);
  assert.match(last(screens), /timepiece/); // the seeded entry for the CLICKED word
});

test('mouse: click maps to the visible line after scrolling and entering word mode', async () => {
  const block = Array.from({ length: 5 }, (_, p) => Array.from({ length: 60 }, (_, i) =>
    p === 1 && i === 30 ? 'garden' : `item${String(p * 60 + i).padStart(3, '0')}`,
  ).join(' ')).join('\n\n');
  const section = { stableId: 'mouse-row-map', kind: 'implicit' as const, blocks: [block] };
  const screens = await renderReader([wheelDown(), wheelDown(), wheelDown(), 'w', clickText('garden')], {
    doc: { sections: [section] },
    seeds: { dictEntry: { word: 'garden', entry: { headword: 'garden', lemma: 'garden', senses: [{ pos: 'noun', definition: 'the expected clicked word.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.doesNotMatch(screens[3]!, /item000/);
  assert.match(last(screens), /the expected clicked word/);
});

test('mouse: clicking deep in a long chunk keeps the reading position when the panel opens', async () => {
  // Use real words throughout so a drift in the selected word is visible.
  const pool = ['apple', 'banana', 'cherry', 'delta', 'echo', 'flora', 'grape', 'hazel', 'indigo', 'jasper', 'kiwi', 'lime', 'mango', 'nutmeg', 'olive', 'pearl', 'quartz', 'rasin', 'sage', 'tulip', 'umber', 'violet', 'walnut', 'xenon', 'yeast', 'zinc'];
  const block = 'zebra ' + Array.from({ length: 12 }, (_, p) => Array.from({ length: 60 }, (_, i) =>
    p === 5 && i === 30 ? 'garden' : pool[(p * 60 + i) % pool.length]).join(' ')).join('\n\n');
  const section = { stableId: 'click-anchor', kind: 'implicit' as const, blocks: [block] };
  const screens = await renderReader([clickText('garden'), '\x1b'], {
    cols: 80, sidebarOpen: false,
    doc: { sections: [section] },
    seeds: {
      progress: sectionId => ({ location: { sectionId, sectionIdx: 0, lineOff: 35 } }),
      dictEntry: { word: 'garden', entry: { headword: 'garden', lemma: 'garden', senses: [{ pos: 'noun', definition: 'a seeded garden.' }], sources: ['seed'], fetchedAt: Date.now() } },
    },
  });
  const clickRow = screens[0]!.split('\n').findIndex(row => row.includes('garden'));
  assert.match(screens[1]!, /a seeded garden/);
  for (const screen of [screens[1]!, last(screens)]) {
    assert.doesNotMatch(screen, /zebra/);
    assert.match(screen.split('\n')[clickRow]!.split('│')[1]!, /garden/);
  }
  assert.ok(highlightedRuns(lastRaw, 80, ROWS, 80).some(run => run.row === clickRow && run.text === 'garden'));
});

test('resume: restored columnFrac + deep position must not re-anchor to the chunk start', async () => {
  // regression: a saved record with a columnFrac different from the default
  // changes the width on the RESTORE render; the width-change rule kept the
  // mount anchor (line 0) unconditionally, the [width] effect re-anchored to
  // its ordinal 0 and the view jumped to the start of the chunk — then the
  // autosave overwrote the user's real position with 0
  const pool = ['apple', 'banana', 'cherry', 'delta', 'echo', 'flora', 'grape', 'hazel', 'indigo', 'jasper', 'kiwi', 'lime', 'mango', 'nutmeg', 'olive', 'pearl', 'quartz', 'rasin', 'sage', 'tulip', 'umber', 'violet', 'walnut', 'xenon', 'yeast', 'zinc'];
  const block = 'zebra ' + Array.from({ length: 12 }, (_, p) => Array.from({ length: 60 }, (_, i) =>
    pool[(p * 60 + i) % pool.length]).join(' ')).join('\n\n');
  const section = { stableId: 'u:0', kind: 'implicit' as const, blocks: [block] };
  const savedLines = layoutSection(section, 39);
  const deep = 40;
  const screens = await renderReader([], {
    doc: { sections: [section] },
    seeds: { progress: (sid) => ({ location: { sectionId: sid, sectionIdx: 0, lineOff: deep }, prefs: { columnFrac: 0.35 } }) },
  });
  const final = last(screens);
  assert.doesNotMatch(final, /zebra/);
  assert.match(final, /Lines 41–/);
  assert.match(final, /Book +━+─+ (?:[3-9]\d|2[5-9])%/);
  assert.equal(final.split('\n')[4]!.split('│')[3]!.trim(), savedLines[deep]);
});

test('mouse: clicking a word whose neighbor splits at the panel width highlights the CLICKED word', async () => {
  // regression: the wrapper breaks 'e-mail' at the hyphen when the panel
  // narrows the column, adding a token to the lookupable stream; the old
  // whole-section ordinal re-anchored the highlight to a DIFFERENT word than
  // the one clicked (the panel stayed correct). The paragraph+occurrence
  // anchor must survive the split.
  const section = { stableId: 'split-click', kind: 'implicit' as const, blocks: [
    'little word word word the e-mail client arrived with dark water news over the sea.',
  ] };
  const seeds = {
    dictEntry: { word: 'client', entry: { headword: 'client', lemma: 'client', senses: [{ pos: 'noun', definition: 'the seeded client entry.' }], sources: ['seed'], fetchedAt: Date.now() } },
    progress: () => ({ location: { sectionId: '', sectionIdx: 0, lineOff: 0 }, prefs: { columnFrac: 0.35 } }),
  };
  const screens = await renderReader([clickText('client', 2)], {
    cols: 64,
    doc: { sections: [section] },
    seeds,
  });
  const final = last(screens);
  assert.match(screens[0]!, /e-mail client/);
  assert.match(final, /the e- +│.*\n +│ +mail client/);
  assert.match(final, /seeded client/); // the CLICKED word's entry
  // the reading column's highlighted word IS the clicked word — not the
  // hyphen fragment or a neighbor (the old ordinal re-anchor landed on 'the')
  const runs = highlightedRuns(lastRaw, 64, ROWS).map((h) => h.text.trim());
  assert.ok(runs.includes('client'), `the clicked word must be highlighted: ${JSON.stringify(runs)}\n${final}`);
  assert.ok(!runs.some((t) => t.endsWith('e-') || t === 'the' || t === 'mail'), `a drifted word must not be highlighted: ${JSON.stringify(runs)}\n${final}`);
});

test('dictionary panel: lowercase j and k scroll by one visible line', async () => {
  const definition = Array.from({ length: 700 }, (_, i) => `meaning${String(i).padStart(3, '0')}`).join(' ');
  const screens = await renderReader([clickText('watch'), 'j', 'k'], {
    seeds: { dictEntry: { word: 'watch', entry: { headword: 'watch', lemma: 'watch', senses: [{ pos: 'noun', definition }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(screens[1]!, /│ 1–\d+ of \d+ +│/);
  assert.match(screens[2]!, /│ 2–\d+ of \d+ +│/);
  assert.match(last(screens), /│ 1–\d+ of \d+ +│/);
});

test('mouse wheel with translation open scrolls it without moving the book', async () => {
  const definition = Array.from({ length: 700 }, (_, i) => `meaning${String(i).padStart(3, '0')}`).join(' ');
  const screens = await renderReader([clickText('Part 2'), clickText('watch'), wheelAt(50, 10), wheelAt(50, 10, false)], {
    doc: { sections: [
      { stableId: 'chapter-one', kind: 'implicit', blocks: ['The first chapter stays behind.'] },
      { stableId: 'chapter-two', kind: 'implicit', blocks: ['A great whale rose from the deep while the crew shall watch the dark water close over it once more.'] },
    ] },
    seeds: { dictEntry: { word: 'watch', entry: { headword: 'watch', lemma: 'watch', senses: [{ pos: 'noun', definition }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  const firstBookLine = (screen: string): string => screen.split('\n').find((line) => line.includes('A great whale'))?.slice(0, 70) ?? '';
  assert.match(screens[2]!, /│ 1–\d+ of \d+ +│/);
  assert.match(screens[3]!, /│ 4–\d+ of \d+ +│/);
  assert.match(screens[4]!, /│ 1–\d+ of \d+ +│/);
  assert.match(screens[4]!, /Section 2\/2/);
  assert.equal(firstBookLine(screens[4]!), firstBookLine(screens[2]!));
});

test('dictionary panel: Ctrl+arrow keys resize the text column', async () => {
  const ctrlRight = '\x1b[1;5C';
  const screens = await renderReader([clickText('whale'), ctrlRight, ctrlRight], { cols: 190, sidebarOpen: false });
  assert.match(screens[1]!, /DICTIONARY/);
  const widestFrame = (screen: string): number => Math.max(0, ...[...screen.matchAll(/╰─+╯/g)].map((m) => m[0].length));
  assert.ok(widestFrame(screens[3]!) > widestFrame(screens[1]!), 'Ctrl+Right should widen the reading column while the dictionary is open');
});

test('reader help: ? floats a framed, scrollable shortcuts window over the page', async () => {
  const screens = await renderReader(['?', '\x1b[6~', '\x1b[6~']);
  assert.match(screens[1]!, /│ t +Open the table of contents/);
  assert.match(screens[1]!, /│ T +Choose a theme/);
  const screen = last(screens);
  assert.match(screens[2]!, /│ S +Start or stop auto-scroll/);
  assert.match(screen, /READER SHORTCUTS/);
  assert.match(screen, /Esc\/\? Close/);
  assert.doesNotMatch(screen, /DICTIONARY/);
  // floating, not full-screen: the reading frame's side border stays visible
  // beside the window (the spliced background stub), and the bottom edge row
  // keeps its place under the window
  assert.match(screen, /│.*╭─ READER SHORTCUTS/, 'background stub missing beside the help window');
  assert.match(screen, /╰─+╯/, 'reading frame bottom edge vanished');
  // the window is smaller than the help text: PgDn pages to it, where the
  // column-resize row lives at the tail
  assert.match(screen, /Ctrl\+←\/→/);
});

test('mouse: wheel momentum stops at the chapter edge, never skips into one', async () => {
  // a flick coalesced into one burst: chapter 1 is 3 lines, so the burst
  // reaches its end mid-animation — the leftover momentum must die at the
  // boundary, not keep stepping into chapter 2 (old bug: it landed 20+ lines
  // deep, or skipped whole chapters via the non-pure position updater)
  const burst = Array.from({ length: 12 }, () => '\x1b[<65;50;5M').join('');
  const long = Array.from({ length: 300 }, (_, i) => `item${String(i).padStart(3, '0')}`).join(' ');
  const screens = await renderReader([burst], {
    doc: { sections: [
      { stableId: 'edge-a', kind: 'implicit', blocks: ['first chapter line one', 'first chapter line two'] },
      { stableId: 'edge-b', kind: 'implicit', blocks: [long] },
    ] },
  });
  const final = last(screens);
  assert.match(final, /Section 2\/2/, 'the burst reaches chapter 2');
  const firstVisible = (s: string): string =>
    s.split('\n').find((l) => /item\d{3}/.test(l))?.match(/item\d{3}/)?.[0] ?? '';
  assert.equal(firstVisible(final), 'item000',
    `momentum must park at the chapter top, not deep inside it (first visible: ${firstVisible(final)})`);
});

test('mouse: wheel scrolls the text', async () => {
  const longLine = 'The ocean held its breath while the ship sailed on through fog and salt and memory again. ';
  // the chunk must span several pages: a one-page chunk is fully visible from
  // the start — the tail-page flow anchor (see advance) has nothing to scroll
  const screens = await renderReader([wheelDown(), wheelDown(), wheelDown()], {
    doc: { sections: [{ stableId: 'u:0', kind: 'implicit', blocks: [longLine.repeat(80)] }] },
  });
  const before = screens[0]!;
  const after = last(screens);
  const firstVisible = (s: string): string => s.split('\n').find((l) => l.includes('ocean')) ?? '';
  assert.notEqual(firstVisible(after), firstVisible(before), `wheel must move the text — first screen row: [${firstVisible(before).trim().slice(0, 60)}]`);
});

test('reader: page scrolling advances through intermediate rows', async () => {
  const block = Array.from({ length: 500 }, (_, i) => `item${String(i).padStart(3, '0')}`).join(' ');
  const screens = await renderReader([' '], {
    doc: { sections: [{ stableId: 'smooth-scroll', kind: 'implicit', blocks: [block] }] },
  });
  const firstVisible = (screen: string): string => screen.split('\n').find((line) => /item\d{3}/.test(line))?.match(/item\d{3}/)?.[0] ?? '';
  assert.notEqual(firstVisible(screens[1]!), firstVisible(last(screens)), 'scroll animation should keep progressing after the first frame');
});

test('mouse: clicking a sidebar chapter jumps to it', async () => {
  const screens = await renderReader([clickText('Chapter Two')], {
    doc: {
      toc: [{ title: 'Chapter One', sectionIdx: 0 }, { title: 'Chapter Two', sectionIdx: 1 }],
      sections: [
        { stableId: 'u:0', kind: 'chapter', title: 'Chapter One', blocks: ['first chapter text'] },
        { stableId: 'u:1', kind: 'chapter', title: 'Chapter Two', blocks: ['second chapter text'] },
      ],
    },
  });
  assert.match(last(screens), /╭─ Chapter Two ─+ Section 2\/2/);
  assert.match(last(screens), /second chapter text/);
});

test('sidebar: closed when a book opens — c shows it', async () => {
  const screens = await renderReader(['c'], { sidebarOpen: false });
  assert.doesNotMatch(screens[0]!, /▸ Part 1/);
  assert.match(last(screens), /▸ Part 1/);
});

test('pdf sidebar: outline chapters replace the wall of page rows', async () => {
  // a pdf document with an outline toc: chapters only, the chapter covering
  // the reading position is the starred one (containment, not exact match)
  const sections = Array.from({ length: 30 }, (_, i) => ({
    stableId: `p:${i}`, kind: 'implicit' as const, blocks: [`page ${i + 1} text`], page: i + 1,
  }));
  const screens = await renderReader(['c'], {
    sidebarOpen: false,
    doc: {
      format: 'pdf',
      toc: [
        { title: '1. Computer Networks', sectionIdx: 0 },
        { title: '2. Application Layer', sectionIdx: 10 },
        { title: '3. Transport Layer', sectionIdx: 20 },
      ],
      sections,
    },
  });
  const screen = last(screens)!;
  assert.match(screen, /1\. Computer Networks/);
  assert.match(screen, /3\. Transport Layer/);
  assert.doesNotMatch(screen, /Page \d/); // no page rows anywhere
  assert.match(screen, /▸ 1\. Computer Networks\s+10%/);
});

test('pdf sidebar: jumping to the current chapter start retains its furthest progress', async () => {
  const sections = Array.from({ length: 30 }, (_, i) => ({
    stableId: `pm:${i}`, kind: 'implicit' as const, blocks: [`page ${i + 1} text`], page: i + 1,
  }));
  const screens = await renderReader(['c', 't', '\r'], {
    sidebarOpen: false, lastSectionIdx: 24,
    doc: {
      format: 'pdf',
      toc: [
        { title: 'Chapter A', sectionIdx: 0 },
        { title: 'Chapter B', sectionIdx: 10 },
        { title: 'Chapter C', sectionIdx: 20 },
      ],
      sections,
    },
  });
  assert.match(screens[0]!, /╭─ UI Frames ─+ Section 25\/30/);
  assert.match(screens[1]!, /▸ Chapter C\s+50%/);
  assert.match(screens[1]!, /╭─ Chapter C ─+ Section 25\/30/);
  assert.match(screens[2]!, /▸ Chapter C/);
  assert.match(last(screens), /╭─ Chapter C ─+ Section 21\/30/);
  assert.match(last(screens), /▸ Chapter C\s+50%/);
});

test('pdf sidebar: no outline at all → collapsed page ranges, not one row per page', async () => {
  const sections = Array.from({ length: 40 }, (_, i) => ({
    stableId: `pr:${i}`, kind: 'implicit' as const, blocks: [`page ${i + 1} text`], page: i + 1,
  }));
  const screens = await renderReader(['c'], {
    sidebarOpen: false,
    doc: { format: 'pdf', toc: [], sections },
  });
  const screen = last(screens)!;
  assert.match(screen, /Pages 1–5/);          // grouped ranges (40 pages / 5)
  assert.match(screen, /Pages 36–40/);        // last range ends at the last page
  assert.doesNotMatch(screen, /(^|\s)Page \d+$/m); // no bare page rows
  const rangeRows = screen.split('\n').filter((l) => /Pages \d+–\d+/.test(l));
  assert.equal(rangeRows.length, 8, '40 pages collapse into 8 range rows');
});

test('mouse off: clicks are inert and the pref persists', async () => {
  const screens = await renderReader(['m', clickText('watch')], { seeds: { prefs: {} } });
  assert.doesNotMatch(last(screens), /DICTIONARY/);
  const prefs = await import('node:fs/promises').then((m) => m.readFile(path.join(lastStateDir, 'prefs.json'), 'utf8').catch(() => '{}'));
  assert.equal(JSON.parse(prefs).mouse, false);
});

test('mouse: clicking a centered heading accounts for the hidden ## prefix and wide characters', async () => {
  const screens = await renderReader([clickText('Loomings', 0, 'last')], {
    sidebarOpen: false,
    doc: { sections: [{ stableId: 'u:h', kind: 'chapter' as const, title: '船 海洋 Loomings at Sea', blocks: ['Some body text here to fill the page.'] }] },
    seeds: { dictEntry: { word: 'loomings', entry: { headword: 'loomings', lemma: 'loomings', senses: [{ pos: 'noun', definition: 'the coming into view.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(last(screens), /DICTIONARY/);
  assert.match(last(screens), /coming into view/);
  assert.ok(highlightedRuns(lastRaw, COLS, ROWS).some(run => run.text === 'Loomings'));
});

test('mouse: click between two words snaps to the nearest word', async () => {
  // text col 7 is the space between "great" and "whale" — nearest is whale
  const screens = await renderReader([clickText('great whale', 5)], {
    seeds: { dictEntry: { word: 'whale', entry: { headword: 'whale', lemma: 'whale', senses: [{ pos: 'noun', definition: 'a very large marine mammal.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(last(screens), /DICTIONARY/);
  assert.match(last(screens), /marine[\s│]*mammal\./);
  assert.ok(highlightedRuns(lastRaw, COLS, ROWS).some(run => run.text === 'whale'));
});

test('mouse: a click on the blank end of a text line still resolves to its nearest word', async () => {
  const screens = await renderReader([clickText('more.', 10)], {
    seeds: { dictEntry: { word: 'more', entry: { headword: 'more', lemma: 'more', senses: [{ pos: 'adverb', definition: 'to a greater extent.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  assert.match(last(screens), /DICTIONARY/);
  assert.match(last(screens), /to a greater extent/);
  assert.ok(highlightedRuns(lastRaw, COLS, ROWS, COLS).some(run => run.text === 'more.'));
});

test('reader frame: short sections still fill the terminal height', async () => {
  const screens = await renderReader([clickText('whale')], {
    rows: 40,
    seeds: { dictEntry: { word: 'whale', entry: { headword: 'whale', lemma: 'whale', senses: [{ pos: 'noun', definition: 'a very large marine mammal.' }], sources: ['seed'], fetchedAt: Date.now() } } },
  });
  const rows = last(screens).split('\n');
  assert.match(rows.at(-3)!, /Book +─+ 0%/);
  assert.match(rows.at(-2)!, /s Save .*e Explain .*Esc Close/);
});

test('reader grid: text, sidebar, and dictionary stay aligned at the terminal bottom', async () => {
  const screen = last(await renderReader([clickText('watch')], { cols: 120 })).split('\n');
  assert.match(screen[2]!, /╭─ UI Frames .*╭─ .*╭─ DICTIONARY/);
  assert.match(screen.at(-4)!, /╰─+╯ +╰─+╯ +╰─+╯/);
  assert.equal(screen[2]!.length, screen.at(-4)!.length);
});
