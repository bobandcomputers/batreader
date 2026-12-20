import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const home = homedir();
const mac = process.platform === 'darwin';
const root = path.join(home, '.local/lib/batreader');
const command = path.join(root, 'bin/batreader');
const receipt = path.join(root, 'install.json');
const marker = 'batreader-standalone/1';
const launcherDir = mac ? path.join(home, 'Applications') :
  path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'applications');

function profiles() {
  const shell = path.basename(process.env.SHELL || (mac ? 'zsh' : 'bash'));
  if (shell === 'zsh') return [path.join(process.env.ZDOTDIR || home, '.zshrc')];
  if (shell === 'fish') return [path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish/conf.d/batreader.fish')];
  if (shell !== 'bash') return [path.join(home, '.profile')];
  const login = ['.bash_profile', '.bash_login', '.profile'].map(file => path.join(home, file)).find(existsSync);
  return [path.join(home, '.bashrc'), login || path.join(home, '.profile')];
}

function addToPath(file, edits) {
  const line = file.endsWith('.fish')
    ? 'fish_add_path --path "$HOME/.local/lib/batreader/bin" # batreader\n'
    : 'case ":$PATH:" in *":$HOME/.local/lib/batreader/bin:"*) ;; *) export PATH="$HOME/.local/lib/batreader/bin:$PATH" ;; esac # batreader\n';
  const created = !existsSync(file);
  const original = created ? '' : readFileSync(file, 'utf8');
  if (original.includes(line)) return;
  const text = original && !original.endsWith('\n') ? `\n${line}` : line;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, text);
  edits.push({ file, created, text });
}

function addLauncher(edits, web = false) {
  const name = web ? 'batreader Web' : 'batreader';
  const launcher = path.join(launcherDir, mac ? `${name}.command` : web ? 'batreader-web.desktop' : 'batreader.desktop');
  if (existsSync(launcher)) return;
  const args = web ? ' web' : '';
  const exec = command.replaceAll('%', '%%').replace(/["`$\\]/g, '\\$&').replaceAll('\\', '\\\\');
  const text = mac ? `#!/bin/sh\nexec "$HOME/.local/lib/batreader/bin/batreader"${args} "$@"\n` :
    `[Desktop Entry]\nType=Application\nName=${name}\nExec="${exec}"${args}\nTerminal=true\nCategories=Office;Viewer;\n`;
  mkdirSync(path.dirname(launcher), { recursive: true });
  writeFileSync(launcher, text, { flag: 'wx', mode: mac ? 0o755 : 0o644 });
  edits.push({ file: launcher, created: true, text });
}

// Keep edits made by the user between install and uninstall.
function undo(edits) {
  for (const { file, created, text } of edits.toReversed()) {
    if (!existsSync(file)) continue;
    const current = readFileSync(file);
    const offset = current.indexOf(text);
    if (offset === -1) continue;
    const end = offset + Buffer.byteLength(text);
    if (created && !offset && end === current.length) {
      rmSync(file);
      continue;
    }
    // A later edit may now rely on the newline we inserted after a user's last line.
    const keepNewline = text.startsWith('\n') && end < current.length;
    writeFileSync(file, Buffer.concat([current.subarray(0, offset + Number(keepNewline)), current.subarray(end)]));
  }
}

function install(previous) {
  const stage = import.meta.dirname;
  const version = execFileSync(process.execPath, [path.join(stage, 'cli/cli.js'), '--version'], { encoding: 'utf8' }).trim();
  const added = [];
  const backup = path.join(stage, '../previous');
  mkdirSync(path.join(stage, 'bin'));
  writeFileSync(path.join(stage, 'bin/batreader'), `#!/bin/sh
app="$HOME/.local/lib/batreader"
exec "$app/node" "$app/cli/cli.js" "$@"
`, { mode: 0o755 });
  try {
    for (const profile of profiles()) addToPath(profile, added);
    addLauncher(added);
    addLauncher(added, true);
    writeFileSync(path.join(stage, 'install.json'), JSON.stringify({ marker, edits: [...(previous?.edits || []), ...added] }));
    if (previous) renameSync(root, backup);
    renameSync(stage, root);
  } catch (error) {
    if (existsSync(backup)) renameSync(backup, root);
    undo(added);
    throw error;
  }
  console.log(`batreader ${version} installed. Open a new terminal.`);
  console.log('Run batreader for the terminal library or batreader web for the browser reader.');
  console.log(`To start in this terminal, run "$HOME/.local/lib/batreader/bin/batreader"`);
  console.log('To remove the app and keep your library, run batreader uninstall.');
}

try {
  const previous = existsSync(receipt) && JSON.parse(readFileSync(receipt, 'utf8'));
  if (existsSync(root) && (lstatSync(root).isSymbolicLink() || previous?.marker !== marker)) {
    throw new Error(`Another folder already exists at ${root}. Move it before installing batreader.`);
  }
  if (process.argv[2] === 'install') install(previous);
  else if (process.argv[2] === 'uninstall' && previous && realpathSync(root) === import.meta.dirname) {
    undo(previous.edits);
    rmSync(root, { recursive: true });
    console.log('Removed batreader. Your books, progress, settings and vocabulary are still on this computer.');
  } else throw new Error('Run batreader uninstall from the account that installed it.');
} catch (error) {
  console.error(`batreader could not finish. ${error.message}`);
  process.exitCode = 1;
}
