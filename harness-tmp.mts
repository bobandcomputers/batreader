/** Offscreen Reader harness — scenario via argv: toc | help | lookup. */
import React from 'react';
import { render } from 'ink';
import { Writable, PassThrough } from 'node:stream';
import fs from 'node:fs';

const scenario = process.argv[2] ?? 'lookup';
const rows = Number(process.env.HROWS ?? 24);
const goCols = Number(process.env.HCOLS ?? 100);
process.stdout.columns = goCols;
process.stdout.rows = rows;

const { Reader } = await import('/home/bob/Desktop/Codes/cli-book-finder/src/ui/reader.tsx');

const chunks: string[] = [];
const stdout = new Writable({
  write(c, _e, cb) { chunks.push(c.toString('utf8')); cb(); },
}) as Writable & { isTTY: boolean; columns: number; rows: number };
(stdout as { isTTY: boolean }).isTTY = true;
stdout.columns = goCols;
stdout.rows = rows;

const stdin = new PassThrough();
(stdin as { isTTY: boolean }).isTTY = true;
const stub = () => stdin;
Object.assign(stdin, { setRawMode: stub, ref: stub, unref: stub });

const doc = {
  bookId: 'harness', format: 'txt' as const,
  meta: { title: 'Test Book' },
  toc: [
    { title: 'Part One: Night', sectionIdx: 0 },
    { title: 'Part Two: Day', sectionIdx: 0 },
  ],
  warnings: [],
  sections: [{
    stableId: 's:0', kind: 'implicit' as const,
    blocks: ['Night fell over the city quietly.', 'Second paragraph continues here with more words.'],
  }],
};

const app = render(React.createElement(Reader, {
  doc, fingerprint: 'fp', onExit() { /* noop */ },
}), { stdout, stdin, exitOnCtrlC: false } as never);

const fire = (k: string, at: number): boolean => setTimeout(() => { stdin.write(k); }, at);
if (scenario === 'toc') fire('t', 500);
else if (scenario === 'help') fire('?', 500);
else { fire('w', 400); fire('\r', 1100); }

setTimeout(() => {
  const text = chunks.join('');
  const clean = text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '');
  const out = `/tmp/h-${scenario}.txt`;
  fs.writeFileSync(out, clean);
  console.error(`WROTE ${out} bytes=${clean.length} rows=${rows} cols=${goCols}`);
  app.unmount();
  setTimeout(() => process.exit(0), 50);
}, scenario === 'lookup' ? 2600 : 1400);
