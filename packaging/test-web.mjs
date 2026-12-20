import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';

// Run with the installed runtime, even on machines with no system Node.js.
const root = path.dirname(process.execPath);
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));

const server = spawn(process.execPath, [path.join(root, 'cli/cli.js'), 'web', '--port', String(port), '--no-open'], {
  stdio: ['ignore', 'pipe', 'inherit'], timeout: 30000,
});
const exited = once(server, 'exit');
try {
  let output = '';
  for await (const chunk of server.stdout) {
    output += chunk;
    if (output.includes('Press Ctrl+C')) break;
  }
  const url = `http://127.0.0.1:${port}`;
  assert.ok(output.includes(url), 'The installed browser host did not start');
  for (const [file, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css']]) {
    const response = await fetch(url + file);
    assert.equal(response.status, 200, file);
    assert.ok(response.headers.get('content-type')?.startsWith(type), file);
    assert.ok((await response.text()).length > 0, file);
  }
  console.log('Installed browser host served the page, JavaScript and CSS.');
} finally {
  server.kill();
  await exited;
}
