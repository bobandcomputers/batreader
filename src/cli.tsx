#!/usr/bin/env node
/**
 * CLI — `batreader` opens the library; `batreader read <file>` jumps
 * straight into the reader; `import`, `vocab`, `cache` maintain the local
 * collection. batreader reads books already on disk — no web sources.
 */

import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openForReading } from './reader/open.js';
import { sha1Hex } from './util/hash.js';
import { mouseRouter } from './ui/mouse.js';
import { migrateLegacyDirs } from './paths.js';

// The source, npm package and standalone bundles place the CLI at different depths.
function packageInfo(): { version: string; standalone?: boolean } {
  let dir = import.meta.dirname;
  for (let i = 0; i < 3; i++) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === 'batreader') return pkg;
    } catch { /* keep walking */ }
    dir = path.dirname(dir);
  }
  return { version: '0.0.0' };
}
const { version, standalone } = packageInfo();

const program = new Command();

program
  .name('batreader')
  .description('Read local books in the terminal or start the browser reader with batreader web.')
  .version(version);

program
  .action(async () => {
    await migrateLegacyDirs();
    if (!process.stdout.isTTY) {
      console.error(JSON.stringify({ error: 'the library needs a TTY' }));
      process.exit(2);
    }
    const { render } = await import('ink');
    const React = (await import('react')).default;
    const { App } = await import('./app.js');
    // mouse sequences must be decoded out of the input stream before Ink sees
    // them — the router is inert until the reader enables capture (`m` toggle)
    const mouse = mouseRouter();
    const inst = render(React.createElement(App), {
      stdin: mouse.stdin,
      // Ink 8 manages the alternate screen itself (enter, full clears, exit
      // restore) — a manual `?1049h` + `2J` from a component races Ink's first
      // frame and can leave a blank screen until the next keypress repaints
      alternateScreen: true,
      // Moving the selection leaves the cover pixels in place.
      incrementalRendering: true,
    });
    // the router holds a 'data' listener on real stdin — without destroy() the
    // process never drains after the UI exits and the terminal hangs
    void inst.waitUntilExit().then(() => mouse.destroy());
  });

program
  .command('config')
  .aliases(['configure', 'setup'])
  .description('run the configuration wizard for reading, word lookup and pronunciation')
  .action(async () => {
    await migrateLegacyDirs();
    const { configure } = await import('./configure.js');
    await configure();
  });

program
  .command('read')
  .argument('<file>')
  .option('--web', 'open this book in the local browser reader')
  .option('--port <port>', 'listening port for --web (default: 4317)')
  .description('open the built-in reader directly on a local book file')
  .action(async (file: string, opts: { web?: boolean; port?: string }) => {
    if (opts.port !== undefined && !opts.web) throw new Error('Use --port with --web.');
    if (/^https?:\/\//i.test(file)) {
      console.error(JSON.stringify({ error: 'batreader opens local files only — download it, then `batreader read <file>` or `batreader import <file>`' }));
      process.exit(2);
    }
    await migrateLegacyDirs();
    if (opts.web) {
      const target = path.resolve(file.replace(/^~/, os.homedir()));
      const bookId = sha1Hex(target);
      await openForReading(bookId, target);
      const { runWebReader } = await import('./web/run.js');
      await runWebReader({ bookId, port: opts.port === undefined ? undefined : Number(opts.port) });
      return;
    }
    if (!process.stdout.isTTY) {
      console.error(JSON.stringify({ error: 'reader needs a TTY' }));
      process.exit(2);
    }
    const { render } = await import('ink');
    const React = (await import('react')).default;
    const { Reader } = await import('./ui/reader.js');
    try {
      // resolve ~ and relative paths so the library bookId matches imports
      const target = path.resolve(file.replace(/^~/, os.homedir()));
      const open = await openForReading(sha1Hex(target), target);
      // local files have no landing page to resolve a title from — the sidebar
      // and bookmarks still deserve a real name, so fall back to the filename
      if (!open.doc.meta.title) {
        open.doc.meta.title = path.basename(target).replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[-_]+/g, ' ').trim() || undefined;
      }
      const mouse = mouseRouter();
      const inst = render(React.createElement(Reader, {
        doc: open.doc,
        fingerprint: open.fingerprint,
        onExit: () => { void inst.unmount(); }, // q must actually leave the process
      }), { stdin: mouse.stdin, alternateScreen: true, incrementalRendering: true });
      void inst.waitUntilExit().then(() => mouse.destroy());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({ error: 'read', detail: msg }));
      process.exit(1);
    }
  });

program
  .command('web')
  .description('open the browser reader; optionally share it with paired local devices')
  .option('--lan', 'allow paired devices over HTTPS (requires --cert and --key)')
  .option('--lan-http', 'allow paired devices over plain HTTP on a trusted local network')
  .option('--port <port>', 'listening port', '4317')
  .option('--cert <file>', 'HTTPS certificate PEM, trusted by your devices')
  .option('--key <file>', 'HTTPS private key PEM')
  .option('--no-open', 'print the address without opening a browser')
  .action(async (opts: { lan?: boolean; lanHttp?: boolean; port: string; cert?: string; key?: string; open?: boolean }) => {
    await migrateLegacyDirs();
    const { runWebReader } = await import('./web/run.js');
    await runWebReader({ ...opts, port: Number(opts.port) });
  });

program
  .command('import')
  .argument('<paths...>', 'local book files (.txt .epub .pdf .html .md)')
  .description('copy local books into your library for offline reading')
  .action(async (paths: string[]) => {
    await migrateLegacyDirs();
    const { importMany } = await import('./reader/import.js');
    const report = await importMany(paths);
    for (const ok of report.imported) console.log(`imported: ${ok.title} (${ok.path})`);
    for (const bad of report.failed) console.error(`failed: ${bad.path} — ${bad.reason}`);
    console.log(`${report.imported.length} imported, ${report.failed.length} failed — open them from the library (batreader)`);
  });

program
  .command('vocab')
  .option('--search <query>')
  .option('--export <file>')
  .option('--json')
  .description('browse your saved vocabulary; --export writes portable JSON')
  .action(async (opts: { search?: string; export?: string; json?: boolean }) => {
    await migrateLegacyDirs();
    const { loadVocabulary, searchVocabulary } = await import('./dict/notebook.js');
    const entries = opts.search ? await searchVocabulary(opts.search) : await loadVocabulary();
    if (opts.export) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(opts.export, JSON.stringify({ format: 'batreader-vocabulary/1', exportedAt: new Date().toISOString(), entries }, null, 2), 'utf8');
      console.log(`exported ${entries.length} entries → ${opts.export}`);
      return;
    }
    if (opts.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (!entries.length) { console.log('No saved words. In the reader, press w to select a word, then S to save it.'); return; }
    for (const e of entries) {
      console.log(`${e.word} (${e.lemma}${e.sensePos ? ` · ${e.sensePos}` : ''}) — ${e.definition.slice(0, 80)}${e.note ? `  [${e.note}]` : ''}`);
    }
    console.log(`\n${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} · export with --export <file>`);
  });

program
  .command('cache')
  .description('cache maintenance (drop saved copies of books no longer in the library)')
  .action(async () => {
    await migrateLegacyDirs();
    const { rm, readdir } = await import('node:fs/promises');
    const path = await import('node:path');
    const { cacheDir } = await import('./paths.js');
    const { loadLibrary } = await import('./reader/library.js');
    const lib = await loadLibrary();
    const keep = new Set(Object.keys(lib));
    const contentDir = path.join(cacheDir(), 'content');
    try {
      const entries = await readdir(contentDir);
      let removed = 0;
      for (const entry of entries) {
        if (keep.has(entry)) continue;
        await rm(path.join(contentDir, entry), { recursive: true, force: true });
        removed++;
      }
      console.log(`pruned ${removed} saved item(s), kept ${keep.size} library book(s)`);
    } catch {
      console.log('content cache empty');
    }
  });

if (standalone) {
  program.command('uninstall')
    .description('remove batreader and keep your books, progress and vocabulary')
    .action(async () => {
      const { execFileSync, spawn } = await import('node:child_process');
      const app = path.dirname(process.execPath);
      if (process.platform === 'win32') {
        // Let Windows remove the runtime after this process exits.
        const uninstaller = spawn(path.join(app, '..', 'Uninstall.exe'), [], { detached: true, stdio: 'ignore' });
        await new Promise<void>((resolve, reject) => {
          uninstaller.once('spawn', resolve).once('error', reject);
        });
        uninstaller.unref();
      } else {
        execFileSync(process.execPath, [path.join(app, 'setup.mjs'), 'uninstall'], { stdio: 'inherit' });
      }
    });
}

program.parseAsync(process.argv).catch((e: unknown) => {
  console.error(`batreader: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
