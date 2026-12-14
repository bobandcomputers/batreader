import { useEffect, useState } from 'react';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import chalk from 'chalk';
import { cacheDir } from '../paths.js';
import type { CoverRequest } from '../reader/cover-worker.js';
import type { LibraryEntry } from '../reader/library.js';

/** Each terminal cell represents two pixels, one per half of the block. */
function coverRows(data: Uint8Array, width: number, height: number): string[] {
  return Array.from({ length: height }, (_, y) => {
    let line = '';
    for (let x = 0; x < width; x++) {
      const top = (2 * y * width + x) * 4;
      const bottom = top + width * 4;
      line += chalk.rgb(data[top], data[top + 1], data[top + 2])
        .bgRgb(data[bottom], data[bottom + 1], data[bottom + 2])('▀');
    }
    return line;
  });
}

export function useCovers(entries: LibraryEntry[], start: number, count: number, width: number, height: number): Map<string, string[]> {
  const [covers, setCovers] = useState<{ width: number; height: number; art: Map<string, string[]> }>();
  useEffect(() => {
    if (!height || chalk.level < 2) return;
    const books = entries.slice(start, start + count)
      .filter(e => e.format === 'epub' || e.format === 'pdf')
      .map(({ bookId, format }) => ({ bookId, format }));
    if (!books.length) return;
    const workerData: CoverRequest = { directory: path.join(cacheDir(), 'content'), books, width, height };
    const file = import.meta.url.endsWith('.ts') ? 'cover-worker.ts' : 'cover-worker.js';
    const worker = new Worker(new URL(`../reader/${file}`, import.meta.url), { workerData });
    const page = new Map<string, string[]>();
    let timer: NodeJS.Timeout | undefined;
    worker.on('message', ({ bookId, data }: { bookId: string; data: Uint8Array }) => {
      page.set(bookId, coverRows(data, width, height));
      timer ??= setTimeout(() => { setCovers({ width, height, art: new Map(page) }); timer = undefined; }, 70);
    });
    worker.on('error', () => { /* title covers also work without an image decoder */ });
    return () => {
      clearTimeout(timer);
      worker.removeAllListeners('message');
      void worker.terminate();
    };
  }, [entries, start, count, width, height]);
  return covers?.width === width && covers.height === height ? covers.art : new Map();
}
