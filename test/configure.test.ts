import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import YAML from 'yaml';

async function fixture(t: TestContext) {
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-config-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = path.join(home, '.config', 'batreader', 'config.yaml');
  const state = path.join(home, 'state');
  await Promise.all([mkdir(path.dirname(config), { recursive: true }), mkdir(state)]);
  const prefs = path.join(state, 'prefs.json');
  const run = (input: string) => spawnSync(process.execPath, [
    '--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../src/cli.tsx'), 'config',
  ], {
    cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, BATREADER_STATE: state, BATREADER_CACHE: path.join(home, 'cache') },
    encoding: 'utf8', input, timeout: 10_000,
  });
  return { home, config, prefs, run };
}

test('config wizard validates choices and preserves user YAML, project overrides and unrelated preferences', async t => {
  const { home, config, prefs, run } = await fixture(t);
  const project = 'dict:\n  online: true\nllm:\n  model: project-only\n';
  await writeFile(path.join(home, 'batreader.yaml'), project);
  await writeFile(config, '# Keep this\ndict:\n  timeoutMs: 4567\nllm:\n  model: personal\n');
  await writeFile(prefs, JSON.stringify({ font: 'Mono', mouse: false, farsi: true }));
  const result = run('badtheme\nsepia\n\n20\n450\n8\nn\nn\n\ny\n\n\n\ny\n');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/Invalid choice/g)?.length, 2);
  assert.match(result.stdout, /OPENAI_API_KEY/);
  const saved = await readFile(config, 'utf8');
  assert.match(saved, /# Keep this/);
  assert.deepEqual(YAML.parse(saved), { dict: { timeoutMs: 4567, online: false, audio: false }, llm: { model: 'personal', enabled: true, endpoint: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' } });
  assert.equal(await readFile(path.join(home, 'batreader.yaml'), 'utf8'), project);
  assert.deepEqual(JSON.parse(await readFile(prefs, 'utf8')), { theme: 'sepia', mouse: false, wpm: 450, scrollLps: 8, farsi: true, font: 'Mono' });
});

test('setup requires confirmation, supports a first run and leaves malformed YAML untouched', async t => {
  const { config, prefs, run } = await fixture(t);
  for (const input of ['q\n', '1\nn\n', '\n'.repeat(8) + 'n\n']) {
    assert.match(run(input).stdout, /Cancelled/);
    await assert.rejects(readFile(config), { code: 'ENOENT' });
    await assert.rejects(readFile(prefs), { code: 'ENOENT' });
  }
  const result = run('\n'.repeat(8) + 'y\n');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(YAML.parse(await readFile(config, 'utf8')).dict, { online: true, audio: true });
  const before = await readFile(prefs, 'utf8');
  await writeFile(config, 'dict: [bad');
  const bad = run('solar\n' + '\n'.repeat(7) + 'y\n');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Check the YAML/);
  assert.equal(await readFile(config, 'utf8'), 'dict: [bad');
  assert.equal(await readFile(prefs, 'utf8'), before);
});
