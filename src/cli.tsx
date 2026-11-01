#!/usr/bin/env node
/**
 * CLI — `bookfind [query]` interactive; --json mechanical mode;
 * `bookfind read <url>`, `bookfind bench`, `bookfind cache`.
 */

import { Command, Option } from 'commander';
import path from 'node:path';
import os from 'node:os';
import { runSearch } from './run-search.js';
import { openForReading } from './reader/open.js';
import { sha1Hex } from './util/hash.js';
import { verifyCachePrune } from './verify/cache.js';
import { notesForJson } from './cli-json.js';
import { detectBackgroundOsc, setDetectedBackground } from './ui/theme.js';

const program = new Command();

program
  .name('bookfind')
  .description('Find books on the web and your configured sources; verify real availability; read in the terminal.')
  .version('0.2.0');

program
  .command('search', { isDefault: true })
  .argument('[query...]', 'book title, `title by author`, or ISBN')
  .addOption(new Option('-p, --profile <profile>', 'search depth').choices(['fast', 'balanced', 'exhaustive']))
  .option('--json', 'machine-readable output (no TUI)')
  .option('--llm', 'enable LLM re-rank for this run (requires configured key)')
  .action(async (queryArgs: string[] | undefined, opts: { profile?: string; json?: boolean; llm?: boolean }) => {
    const query = (queryArgs ?? []).join(' ').trim();
    if (opts.json || !process.stdout.isTTY) {
      if (!query) {
        console.error(JSON.stringify({ error: 'query required for --json mode' }));
        process.exit(2);
      }
      const res = await runSearch(query, { profile: opts.profile });
      console.log(JSON.stringify(jsonPayload(res, opts), null, 2));
      return;
    }
    const bg = await detectBackgroundOsc();
    setDetectedBackground(bg);
    const { render } = await import('ink');
    const React = (await import('react')).default;
    const { App } = await import('./app.js');
    if (opts.llm) process.env.BOOKFIND_LLM = '1';
    render(React.createElement(App, { query: query || undefined, profile: opts.profile as 'fast' | 'balanced' | 'exhaustive' | undefined }));
  });

program
  .command('read')
  .argument('<url>')
  .option('--column <n>', 'reader column width', '78')
  .description('open the built-in reader directly on a book URL')
  .action(async (url: string) => {
    if (!process.stdout.isTTY) {
      console.error(JSON.stringify({ error: 'reader needs a TTY' }));
      process.exit(2);
    }
    const { render } = await import('ink');
    const React = (await import('react')).default;
    const { Reader } = await import('./ui/reader.js');
    try {
      // resolve local paths so the library bookId matches imports (no duplicate entries)
      const target = /^https?:\/\//i.test(url) ? url : path.resolve(url.replace(/^~/, os.homedir()));
      const open = await openForReading(sha1Hex(target), target);
      render(React.createElement(Reader, {
        doc: open.doc,
        fingerprint: open.fingerprint,
        onExit: () => { /* ink handles teardown via exitOnCtrlC + our onExit */ },
      }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({ error: 'read', detail: msg }));
      process.exit(1);
    }
  });

program
  .command('bench')
  .option('--profile <profile>')
  .option('--record')
  .description('run the ranking benchmark (record/replay via bench/fixtures)')
  .action(async (opts: { profile?: string; record?: boolean }) => {
    const { runBench } = await import('../bench/run.js');
    await runBench({ profile: opts.profile, record: opts.record ?? false, live: !opts.record });
  });

program
  .command('import')
  .argument('<paths...>', 'local book files (.txt .epub .pdf .html .md)')
  .description('copy local books into your library for offline reading')
  .action(async (paths: string[]) => {
    const { importMany } = await import('./reader/import.js');
    const report = await importMany(paths);
    for (const ok of report.imported) console.log(`imported: ${ok.title} (${ok.path})`);
    for (const bad of report.failed) console.error(`failed: ${bad.path} — ${bad.reason}`);
    console.log(`${report.imported.length} imported, ${report.failed.length} failed — open them from the library (bookfind)`);
  });

program
  .command('vocab')
  .option('--search <query>')
  .option('--export <file>')
  .option('--json')
  .description('browse your saved vocabulary; --export writes portable JSON')
  .action(async (opts: { search?: string; export?: string; json?: boolean }) => {
    const { loadVocabulary, searchVocabulary } = await import('./dict/notebook.js');
    const entries = opts.search ? await searchVocabulary(opts.search) : await loadVocabulary();
    if (opts.export) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(opts.export, JSON.stringify({ format: 'bookfind-vocabulary/1', exportedAt: new Date().toISOString(), entries }, null, 2), 'utf8');
      console.log(`exported ${entries.length} entries → ${opts.export}`);
      return;
    }
    if (opts.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (!entries.length) { console.log('vocabulary is empty — select words in the reader with w, then s'); return; }
    for (const e of entries) {
      console.log(`${e.word} (${e.lemma}${e.sensePos ? ` · ${e.sensePos}` : ''}) — ${e.definition.slice(0, 80)}${e.note ? `  [${e.note}]` : ''}`);
    }
    console.log(`\n${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} · export with --export <file>`);
  });

program
  .command('cache')
  .description('cache maintenance (prune verification + content cache)')
  .action(async () => {
    await verifyCachePrune();
    const { rm, readdir, stat } = await import('node:fs/promises');
    const path = await import('node:path');
    const { cacheDir } = await import('./paths.js');
    const { loadLibrary } = await import('./reader/library.js');
    // imported books (local-path provenance) keep their offline copy — the source file may be gone
    const lib = await loadLibrary();
    const keep = new Set(Object.values(lib).filter((e) => !/^https?:\/\//i.test(e.url)).map((e) => e.bookId));
    const contentDir = path.default.join(cacheDir(), 'content');
    try {
      const entries = await readdir(contentDir);
      let removed = 0;
      for (const entry of entries) {
        if (keep.has(entry)) continue;
        await rm(path.default.join(contentDir, entry), { recursive: true, force: true });
        removed++;
      }
      console.log(`pruned ${removed} cached item(s), kept ${keep.size} imported book(s)`);
    } catch {
      console.log('content cache empty');
    }
  });

program.parseAsync(process.argv).catch((e: unknown) => {
  console.error(`bookfind: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});

function jsonPayload(res: Awaited<ReturnType<typeof runSearch>>, opts: { llm?: boolean }): unknown {
  return {
    query: res.query,
    stoppedBy: res.coverage.stoppedBy,
    durationMs: res.coverage.durationMs,
    providers: res.coverage.providers,
    queriesExecuted: res.coverage.queriesExecuted,
    pool: {
      discovered: res.coverage.rawCandidates,
      unique: res.uniqueCandidates,
      verified: res.verifiedCount,
      eligible: res.eligibleCount,
      shown: res.ranked.filter((r) => r.eligible).length,
    },
    notes: notesForJson(res.coverage.notes),
    results: res.ranked.filter((r) => r.eligible).map((r) => ({
      title: r.title,
      authors: r.authors,
      url: r.frames[0]?.url,
      source: [...new Set(r.frames.map((f) => f.source))],
      availability: r.availability ? { status: r.availability.status, confidence: r.availability.confidence, formats: r.availability.formats, evidence: r.availability.evidence } : 'unverified',
      scores: r.scores,
      reasonCodes: r.reasonCodes,
    })),
  };
}
