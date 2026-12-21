import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('browser lookup responds locally first, then enriches English and Persian separately', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'batreader-web-lookup-'));
  const previous = { state: process.env.BATREADER_STATE, cache: process.env.BATREADER_CACHE };
  process.env.BATREADER_STATE = path.join(home, 'state');
  process.env.BATREADER_CACHE = path.join(home, 'cache');
  const originalFetch = globalThis.fetch;
  let remoteCalls: string[] = [];
  let app: Awaited<ReturnType<typeof import('../src/web/server.js').startWebServer>> | undefined;
  try {
    const [{ importLocalBook }, { openForReading }, { savePrefs }, server] = await Promise.all([
      import('../src/reader/import.js'), import('../src/reader/open.js'), import('../src/reader/prefs.js'), import('../src/web/server.js'),
    ]);
    const file = path.join(home, 'Dictionary fixture.txt');
    await writeFile(file, 'The light from the window crossed the quiet room.');
    const imported = await importLocalBook(file);
    const bookId = imported.imported[0]!.bookId;
    const opened = await openForReading(bookId, file);
    const sectionIdx = 0;
    const block = opened.doc.sections[sectionIdx]!.blocks.findIndex(value => value.includes('light'));
    assert.notEqual(block, -1);
    const offset = opened.doc.sections[sectionIdx]!.blocks[block]!.indexOf('light');
    await savePrefs({ farsi: true });
    app = await server.startWebServer({ port: 0 });
    const paired = await originalFetch(`${app.url}/api/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: app.pairingCode }),
    });
    assert.equal(paired.status, 200);
    const cookie = paired.headers.get('set-cookie')!.split(';')[0]!;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      remoteCalls.push(url);
      if (url.includes('en.wiktionary.org')) return Promise.resolve(new Response(JSON.stringify({ en: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A clear online definition.' }] }] }), { status: 200 }));
      if (url.includes('abadis.ir')) return Promise.resolve(new Response('temporarily unavailable', { status: 503 }));
      if (url.includes('datamuse')) return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
      return Promise.resolve(new Response('blocked', { status: 403 }));
    }) as typeof fetch;

    const start = Date.now();
    const localResponse = await originalFetch(`${app.url}/api/books/${bookId}/lookup`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sectionIdx, block, offset }),
    });
    const local = await localResponse.json() as { result: { entry: { sources: string[] } | null }; pendingOnline: boolean; farsiPending: boolean };
    assert.ok(Date.now() - start < 500, 'initial lookup should not wait for a network response');
    assert.deepEqual(local.result.entry?.sources, ['seed']);
    assert.equal(local.pendingOnline, true);
    assert.equal(local.farsiPending, true);
    assert.equal(remoteCalls.length, 0, 'the local response starts no remote request');

    const onlineResponse = await originalFetch(`${app.url}/api/books/${bookId}/lookup-online`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sectionIdx, block, offset }),
    });
    const online = await onlineResponse.json() as { result: { entry: { senses: Array<{ definition: string }> } | null } };
    assert.equal(online.result.entry?.senses[0]?.definition, 'A clear online definition.');
    assert.ok(remoteCalls.some(url => url.includes('en.wiktionary.org')));

    const farsiResponse = await originalFetch(`${app.url}/api/books/${bookId}/farsi`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sectionIdx, block, offset }),
    });
    assert.deepEqual(await farsiResponse.json(), { farsi: null });
    assert.ok(remoteCalls.some(url => url.includes('abadis.ir')));
  } finally {
    globalThis.fetch = originalFetch;
    await app?.close();
    if (previous.state === undefined) delete process.env.BATREADER_STATE; else process.env.BATREADER_STATE = previous.state;
    if (previous.cache === undefined) delete process.env.BATREADER_CACHE; else process.env.BATREADER_CACHE = previous.cache;
    await rm(home, { recursive: true, force: true });
  }
});
