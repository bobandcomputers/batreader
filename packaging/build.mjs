import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import JSZip from 'jszip';

const { name, version } = JSON.parse(readFileSync('package.json'));
const release = path.resolve('release');
const cache = process.env.BATREADER_RUNTIME_CACHE || path.join(release, '.cache');
const staging = mkdtempSync(path.join(tmpdir(), 'batreader-build-'));
const app = path.join(staging, 'app');
const files = [];

// Official Node release archives, pinned to the hashes in nodejs.org/dist/v24.23.0/SHASUMS256.txt.
const nodeVersion = '24.23.0';
const checksums = {
  'linux-x64': '87245483164e626bcc267117435d5642609c53df37a26cc51d9545cc9956b49a',
  'linux-arm64': 'bf65da170e4379961830989f2ae8e56cc537797ff836568da955ea66a267a7fd',
  'darwin-x64': 'fea7684ed898b204119a840a8283e7062eb61c5a185c1965996d2ebfc36ef666',
  'darwin-arm64': 'fceeebf57c1f4f18aa6aa92114e60e3a55fa8a31210fffac52a2886b24a957c6',
  'win-x64': '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772',
  'win-arm64': 'aae1d7736df4a9ba8d29aa4e15690b067f3444d19c1988ffddc9edfa7e9fc348',
};

function hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function runtime(platform, arch) {
  const target = `${platform}-${arch}`;
  const base = `node-v${nodeVersion}-${target}`;
  const windows = platform === 'win';
  const archive = base + (windows ? '.zip' : '.tar.gz');
  const file = path.join(cache, archive);
  if (!existsSync(file)) {
    console.log(`Fetching ${archive}`);
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', `${file}.part`, `https://nodejs.org/dist/v${nodeVersion}/${archive}`], { stdio: 'inherit' });
    renameSync(`${file}.part`, file);
  }
  if (hash(file) !== checksums[target]) throw new Error(`Checksum mismatch for ${file}. Delete this archive and rebuild.`);
  const extract = member => execFileSync(windows ? 'unzip' : 'tar',
    [windows ? '-p' : '-xOf', file, `${base}/${member}`], { maxBuffer: 200 * 1024 * 1024 });
  writeFileSync(path.join(staging, `node-${arch}`), extract(windows ? 'node.exe' : 'bin/node'), { mode: 0o755 });
  if (arch === 'x64') writeFileSync(path.join(app, 'NODE-LICENSE.txt'), extract('LICENSE'));
}

function notices() {
  const packages = JSON.parse(readFileSync('package-lock.json')).packages;
  const notices = [];
  for (const [dir, pkg] of Object.entries(packages)) {
    if (!dir || pkg.dev) continue;
    const { name, author } = JSON.parse(readFileSync(path.join(dir, 'package.json')));
    const license = readdirSync(dir).find(f => /^licen[sc]e\b/i.test(f));
    const text = license ? readFileSync(path.join(dir, license), 'utf8') :
      name === 'isarray' ? readFileSync(path.join(dir, 'README.md'), 'utf8').split('## License').at(-1) : author;
    notices.push(`${name} ${pkg.version} (${pkg.license})\n${text}`);
  }
  writeFileSync(path.join(app, 'DEPENDENCIES.txt'), notices.join('\n\n'));
}

async function bundle() {
  await build({
    entryPoints: {
      'cli/cli': 'dist/src/cli.js',
      'reader/cover-worker': 'dist/src/reader/cover-worker.js',
      'reader/media-worker': 'dist/src/reader/media-worker.js',
    },
    outdir: app, bundle: true, format: 'esm', platform: 'node', target: 'node24',
    // Keep dynamic imports lazy. The cover URL is relative to the loaded UI module.
    splitting: true, chunkNames: 'chunks/[name]-[hash]',
    define: { 'process.env.NODE_ENV': '"production"' },
    external: ['react-devtools-core'], // Ink probes for this optional debugger in development.
    banner: { js: `import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url);` },
  });
  // pdf.js loads its own worker through CommonJS at runtime.
  for (const file of ['pdf-parse/package.json', 'pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js',
    'pdf-parse/lib/pdf.js/v1.10.100/build/pdf.worker.js', 'node-ensure/index.js', 'node-ensure/package.json']) {
    const src = path.join('node_modules', file);
    mkdirSync(path.dirname(path.join(app, src)), { recursive: true });
    copyFileSync(src, path.join(app, src));
  }
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name, version, type: 'module', standalone: true }));
  cpSync('dist/src/web/public', path.join(app, 'web/public'), { recursive: true });
  mkdirSync(path.join(app, 'docs'), { recursive: true });
  copyFileSync('docs/installation.md', path.join(app, 'docs/installation.md'));
  copyFileSync('docs/browser-reader.md', path.join(app, 'docs/browser-reader.md'));
  copyFileSync('LICENSE', path.join(app, 'LICENSE'));
  notices();
  const found = execFileSync(process.execPath, [path.join(app, 'cli/cli.js'), '--version'], { encoding: 'utf8' });
  if (found.trim() !== version) throw new Error(`Unexpected packaged version: ${found}`);
}

async function unix(platform) {
  const mac = platform === 'darwin';
  const payload = path.join(staging, 'payload.tar.gz');
  copyFileSync('packaging/unix/setup.mjs', path.join(app, 'setup.mjs'));
  execFileSync('tar', ['-czf', payload, '-C', staging, 'app', 'node-x64', 'node-arm64']);
  const stub = readFileSync('packaging/unix/install.sh', 'utf8').replaceAll('\r\n', '\n').trimEnd() + '\n';
  const script = stub.replace('@SYSTEM@', mac ? 'Darwin' : 'Linux').replace('@PAYLOAD@', String(stub.split('\n').length));
  const installer = Buffer.concat([Buffer.from(script), readFileSync(payload)]);
  if (mac) {
    const zip = new JSZip();
    zip.file('Install batreader.command', installer, { unixPermissions: 0o100755 });
    const file = path.join(release, 'batreader-macOS.zip');
    writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }));
    return file;
  }
  const file = path.join(release, 'batreader-linux.sh');
  writeFileSync(file, installer);
  chmodSync(file, 0o755);
  return file;
}

function windows() {
  rmSync(path.join(app, 'setup.mjs'), { force: true });
  const file = path.join(release, 'batreader-Windows-Setup.exe');
  execFileSync('makensis', ['-V2', `-DVERSION=${version}`, `-DSTAGING=${staging}`, `-DOUTPUT=${file}`, 'packaging/windows/installer.nsi'], { stdio: 'inherit' });
  return file;
}

try {
  mkdirSync(release, { recursive: true });
  mkdirSync(cache, { recursive: true });
  await bundle();
  for (const platform of ['linux', 'darwin', 'win']) {
    console.log(`Packaging ${name} ${version} for ${platform}`);
    for (const arch of ['x64', 'arm64']) runtime(platform, arch);
    files.push(platform === 'win' ? windows() : await unix(platform));
  }
  const sums = files.map(file => `${hash(file)}  ${path.basename(file)}\n`).join('');
  writeFileSync(path.join(release, 'SHA256SUMS.txt'), sums);
  console.log(sums);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
