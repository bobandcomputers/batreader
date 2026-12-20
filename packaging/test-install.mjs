import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mac = process.platform === 'darwin';
const version = JSON.parse(readFileSync('package.json')).version;
const home = mkdtempSync(path.join(tmpdir(), 'Reader home '));
const tools = path.join(home, 'system');
const profile = path.join(home, mac ? '.zshrc' : '.bashrc');
const launcher = path.join(home, mac ? 'Applications/batreader.command' : '.local/share/applications/batreader.desktop');
const webLauncher = path.join(home, mac ? 'Applications/batreader Web.command' : '.local/share/applications/batreader-web.desktop');
const root = path.join(home, '.local/lib/batreader');
const state = path.join(home, '.local/state/batreader');
const env = { HOME: home, PATH: tools, SHELL: mac ? '/bin/zsh' : '/bin/bash' };
const run = (cmd, args) => execFileSync(cmd, args, { cwd: home, env, encoding: 'utf8', timeout: 60000 }).trim();

try {
  // Give the installer only OS utilities, even on runners with a preinstalled Node.
  mkdirSync(tools);
  for (const cmd of ['uname', 'tar', 'gzip', 'tail', 'mv', 'rm', 'mktemp', 'mkdir']) {
    symlinkSync(existsSync(`/bin/${cmd}`) ? `/bin/${cmd}` : `/usr/bin/${cmd}`, path.join(tools, cmd));
  }
  if (mac) execFileSync('unzip', ['-q', 'release/batreader-macOS.zip', '-d', home]);
  const install = () => mac ? run(path.join(home, 'Install batreader.command'), []) : run('/bin/sh', [path.resolve('release/batreader-linux.sh')]);
  const batreader = (...args) => run('/bin/sh', ['-c', '. "$1"; shift; exec batreader "$@"', 'sh', profile, ...args]);
  writeFileSync(profile, '# keep this line');
  console.log(install());
  assert.equal(batreader('--version'), version);
  assert.match(batreader('--help'), /uninstall/);
  if (mac) assert.equal(run(launcher, ['--version']), version);
  else assert.match(readFileSync(launcher, 'utf8'), /Terminal=true/);
  if (mac) assert.match(run(webLauncher, ['--help']), /--no-open/);
  else assert.match(readFileSync(webLauncher, 'utf8'), /^Exec=.*batreader" web$/m);
  assert.ok(existsSync(path.join(root, 'docs/installation.md')));
  console.log(run(path.join(root, 'node'), [path.resolve('packaging/test-web.mjs')]));

  const book = 'The Tides.txt';
  writeFileSync(path.join(home, book), 'We reached the shore at dusk.');
  assert.match(batreader('import', book), /1 imported, 0 failed/);
  const library = readFileSync(path.join(state, 'library.json'), 'utf8');
  const [id] = Object.keys(JSON.parse(library));
  const copy = path.join(home, '.cache/batreader/content', id, 'raw.bin');
  const progress = path.join(state, 'progress.json');
  const prefs = path.join(state, 'prefs.json');
  writeFileSync(prefs, JSON.stringify({ theme: 'paper' }));
  writeFileSync(progress, JSON.stringify({ [id]: { location: { lineOff: 12 } } }));
  writeFileSync(path.join(state, 'vocabulary.json'), '[{"word":"tides"}]');
  appendFileSync(profile, '# later edit\n');
  const updated = readFileSync(profile, 'utf8');
  install();
  assert.equal(readFileSync(profile, 'utf8'), updated);
  assert.deepEqual(JSON.parse(batreader('vocab', '--json')), [{ word: 'tides' }]);
  console.log(batreader('uninstall'));
  assert.ok(!existsSync(root) && !existsSync(launcher) && !existsSync(webLauncher));
  assert.equal(readFileSync(profile, 'utf8'), '# keep this line\n# later edit\n');
  assert.equal(readFileSync(path.join(state, 'library.json'), 'utf8'), library);
  assert.equal(readFileSync(copy, 'utf8'), readFileSync(path.join(home, book), 'utf8'));
  assert.equal(JSON.parse(readFileSync(progress))[id].location.lineOff, 12);
  assert.equal(JSON.parse(readFileSync(prefs)).theme, 'paper');
  assert.equal(JSON.parse(readFileSync(path.join(state, 'vocabulary.json')))[0].word, 'tides');
  console.log(`${process.platform} ${process.arch} install, update and removal passed.`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
