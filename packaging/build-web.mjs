import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const destination = 'dist/src/web/public';
await mkdir(destination, { recursive: true });
await build({
  entryPoints: ['src/web/client/main.tsx'], outfile: `${destination}/app.js`,
  bundle: true, minify: true, format: 'iife', platform: 'browser', target: ['safari16', 'chrome110'],
  define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'eof',
});
await copyFile('src/web/client/index.html', `${destination}/index.html`);
await copyFile('src/web/client/style.css', `${destination}/app.css`);
