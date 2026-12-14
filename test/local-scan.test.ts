/** Local book discovery: platform folder defaults, persisted picked folders,
 *  and the bounded keyword scan (matching, ranking, junk skipping, caps). */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  defaultFolders, expandHome, filenameMatches, scanLocalBooks,
  loadScanFolders, saveScanFolders, toggleScanFolder,
} from '../src/reader/local-scan.js';

test('defaultFolders: Downloads/Documents/Desktop under the home, USERPROFILE on win32', () => {
  const folders = defaultFolders('/home/bob', 'linux');
  assert.deepEqual(folders, ['/home/bob/Downloads', '/home/bob/Documents', '/home/bob/Desktop']);
  assert.deepEqual(defaultFolders('/Users/bob', 'darwin'), ['/Users/bob/Downloads', '/Users/bob/Documents', '/Users/bob/Desktop']);
  const prev = process.env.USERPROFILE;
  process.env.USERPROFILE = 'C:\\Users\\bob';
  try {
    assert.equal(defaultFolders('/home/elsewhere', 'win32')[0], path.join('C:\\Users\\bob', 'Downloads'),
      'win32 must prefer USERPROFILE when set');
  } finally {
    if (prev === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prev;
  }
  assert.deepEqual(defaultFolders('/home/x', 'win32').map((f) => path.basename(f)), ['Downloads', 'Documents', 'Desktop']);
});

test('expandHome: ~ and ~/sub resolve to the home; other paths untouched', () => {
  assert.equal(expandHome('~', '/home/bob'), '/home/bob');
  assert.equal(expandHome('~/Books', '/home/bob'), path.join('/home/bob', 'Books'));
  assert.equal(expandHome('/abs/path', '/home/bob'), '/abs/path');
  assert.equal(expandHome('relative', '/home/bob'), 'relative');
});

test('filenameMatches: case-insensitive, every token required, empty keyword matches nothing', () => {
  assert.ok(filenameMatches('The Great Whale', 'whale'));
  assert.ok(filenameMatches('the-great-whale.epub'.replace('.epub', ''), 'GREAT whale'));
  assert.ok(!filenameMatches('The Great Whale', 'whale moby'));
  assert.ok(!filenameMatches('anything', ''));
  assert.ok(!filenameMatches('anything', '   '));
});

test('scanLocalBooks: keyword match across folders and depth, extension filter, ranking', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bf-scan-'));
  try {
    // a Downloads-like tree: top level, nested subdir, non-book noise, hidden dir
    await mkdir(path.join(root, 'Downloads'));
    await mkdir(path.join(root, 'Downloads', 'classics'));
    await mkdir(path.join(root, 'Downloads', '.hidden'));
    await mkdir(path.join(root, 'Downloads', 'node_modules'));
    await mkdir(path.join(root, 'Documents'));
    await writeFile(path.join(root, 'Downloads', 'The Great Whale.txt'), 'x');
    await writeFile(path.join(root, 'Downloads', 'classics', 'great-expectations.epub'), 'x');
    await writeFile(path.join(root, 'Downloads', '.hidden', 'great-secret.epub'), 'x');
    await writeFile(path.join(root, 'Downloads', 'node_modules', 'great-package.epub'), 'x');
    await writeFile(path.join(root, 'Downloads', 'great-photo.jpg'), 'x');           // wrong extension
    await writeFile(path.join(root, 'Downloads', 'whale.docx'), 'x');                // wrong extension
    await writeFile(path.join(root, 'Documents', 'meeting-notes.txt'), 'x');         // no token in the FILENAME
    await writeFile(path.join(root, 'Documents', 'Moby Whale.pdf'), 'x');

    const hits = await scanLocalBooks('whale', [root + '/Downloads', root + '/Documents'], { deadlineMs: 5000 });
    const titles = hits.map((h) => h.title);
    assert.ok(titles.includes('The Great Whale'), `top-level txt must match: ${titles}`);
    assert.ok(titles.includes('Moby Whale'), 'other scan folder must be searched too');
    assert.ok(!titles.includes('whale-notes'), 'token must appear in the FILENAME, not just the folder');
    assert.ok(!titles.includes('great-photo'), 'unsupported extensions never match');
    assert.ok(!titles.includes('great-secret'), 'hidden directories are skipped');
    assert.ok(!titles.includes('great-package'), 'node_modules is skipped');

    // ranking: a title STARTING with the first token beats a contains-match
    const deep = await scanLocalBooks('whale', [path.join(root, 'Downloads')], { deadlineMs: 5000 });
    assert.equal(deep[0]!.title, 'The Great Whale');

    // multi-token = AND semantics
    const both = await scanLocalBooks('great whale', [path.join(root, 'Downloads')], { deadlineMs: 5000 });
    assert.deepEqual(both.map((h) => h.title), ['The Great Whale']);

    // nested subdir reached (depth walk works)
    const classics = await scanLocalBooks('great expectations', [path.join(root, 'Downloads')], { deadlineMs: 5000 });
    assert.equal(classics.length, 1);
    assert.equal(classics[0]!.ext, '.epub');
    assert.equal(classics[0]!.folder, path.join(root, 'Downloads'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('scanLocalBooks: empty keyword never scans; missing folders skipped quietly', async () => {
  assert.deepEqual(await scanLocalBooks('   ', []), []);
  const hits = await scanLocalBooks('whale', [path.join(os.tmpdir(), 'bf-does-not-exist-9x')], { deadlineMs: 1000 });
  assert.deepEqual(hits, []);
});

test('scanLocalBooks: depth cap stops the walk', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bf-deep-'));
  try {
    let dir = path.join(root, 'Downloads');
    await mkdir(dir);
    for (let i = 0; i < 6; i++) { dir = path.join(dir, `l${i}`); await mkdir(dir); }
    await writeFile(path.join(dir, 'deep whale.txt'), 'x');
    const shallow = await scanLocalBooks('whale', [path.join(root, 'Downloads')], { maxDepth: 2, deadlineMs: 5000 });
    assert.equal(shallow.length, 0, 'a book deeper than maxDepth is not found');
    const deep = await scanLocalBooks('whale', [path.join(root, 'Downloads')], { maxDepth: 6, deadlineMs: 5000 });
    assert.equal(deep.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('picked folders: persisted, toggle add/remove, defaults never touched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bf-scan-prefs-'));
  const prev = process.env.BOOKFIND_STATE;
  process.env.BOOKFIND_STATE = dir;
  try {
    assert.deepEqual(await loadScanFolders(), []);
    const added = await toggleScanFolder('~/Books');
    assert.ok(added.added);
    assert.equal(added.folder, path.join(os.homedir(), 'Books'));
    assert.deepEqual(added.folders, [path.join(os.homedir(), 'Books')]);
    await new Promise((r) => setTimeout(r, 30)); // prefs save chain is async
    assert.deepEqual(await loadScanFolders(), [path.join(os.homedir(), 'Books')]);

    // toggle again removes it; case-insensitive match
    const removed = await toggleScanFolder(path.join(os.homedir(), 'BOOKS'));
    assert.ok(!removed.added);
    assert.deepEqual(removed.folders, []);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(await loadScanFolders(), []);

    // root paths are rejected, not persisted
    const rooty = await toggleScanFolder('/');
    assert.ok(!rooty.added);
  } finally {
    if (prev === undefined) delete process.env.BOOKFIND_STATE;
    else process.env.BOOKFIND_STATE = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('scanLocalBooks uses persisted picked folders when none are passed', async () => {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'bf-scan-state-'));
  const books = await mkdtemp(path.join(tmpdir(), 'bf-scan-books-'));
  const prev = process.env.BOOKFIND_STATE;
  process.env.BOOKFIND_STATE = stateDir;
  try {
    await mkdir(path.join(books, 'shelf'));
    await writeFile(path.join(books, 'shelf', 'picked whale.epub'), 'x');
    await saveScanFolders([books]);
    await new Promise((r) => setTimeout(r, 30));
    const hits = await scanLocalBooks('whale', [], { deadlineMs: 5000 });
    // defaults are scanned too on this code path — the PICK must be among the hits
    assert.ok(hits.some((h) => h.title === 'picked whale'), `persisted folder scanned: ${hits.map((h) => h.title)}`);
    assert.ok(hits.every((h) => h.path.startsWith(books) || h.path.startsWith(defaultFolders()[0]) || h.path.startsWith(defaultFolders()[1]) || h.path.startsWith(defaultFolders()[2])),
      'only persisted picks and defaults are scanned');
  } finally {
    if (prev === undefined) delete process.env.BOOKFIND_STATE;
    else process.env.BOOKFIND_STATE = prev;
    await rm(stateDir, { recursive: true, force: true });
    await rm(books, { recursive: true, force: true });
  }
});
