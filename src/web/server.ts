import { createServer as httpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { DeviceAuth } from './auth.js';
import { bookCover } from './covers.js';
import { loadLibrary, upsertLibrary, flushLibraryWrites } from '../reader/library.js';
import { openForReading, writeContentCacheFile, type OpenResult } from '../reader/open.js';
import { loadAllProgress, loadProgress, saveProgress, ProgressConflict, type ProgressLocation, type ProgressRecord } from '../reader/persistence.js';
import { portableLocation } from '../reader/position.js';
import { readingStats, readingText } from '../reader/reading-stats.js';
import { loadPrefs, savePrefs } from '../reader/prefs.js';
import { cacheDir, ensureDir } from '../paths.js';
import { SUPPORTED } from '../reader/import.js';
import { THEMES, DEFAULT_THEME_NAME } from '../ui/theme.js';
import { loadConfig } from '../config.js';
import { lookup, lookupLocal, lookupOnline } from '../dict/service.js';
import { fetchFarsi, readCachedFarsi } from '../dict/farsi.js';
import { explainInContext } from '../dict/context.js';
import { loadVocabulary, saveVocabEntry, setVocabNote } from '../dict/notebook.js';
import { sentenceForOccurrence } from '../dict/words.js';
import { cleanWordToken, wordLinks } from '../dict/lemmatize.js';
import { loadPronunciation } from '../dict/pronunciation.js';
import { listSystemFontFaces } from '../reader/fonts.js';
import type { ReaderDocument } from '../reader/doc-model.js';
import { readPdfImage } from '../verify/pdf-crop.js';

export interface WebServerOptions { port?: number; lan?: boolean; lanHttp?: boolean; cert?: string; key?: string }
class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function startWebServer(options: WebServerOptions = {}) {
  if (options.lan && options.lanHttp) throw new Error('Choose either --lan or --lan-http.');
  if (options.lan && (!options.cert || !options.key)) throw new Error('LAN reading requires HTTPS. Pass --cert <certificate.pem> and --key <private-key.pem>. See docs/browser-reader.md for phone setup.');
  if (Boolean(options.cert) !== Boolean(options.key)) throw new Error('Provide both --cert and --key.');
  if (options.lanHttp && (options.cert || options.key)) throw new Error('Use --cert and --key with --lan, or omit them with --lan-http.');
  const tls = options.cert && options.key ? { cert: await readFile(options.cert), key: await readFile(options.key), minVersion: 'TLSv1.2' as const } : undefined;
  const allowLan = Boolean(options.lan || options.lanHttp);
  const auth = new DeviceAuth();
  const addresses = Object.values(networkInterfaces()).flat().filter(n => n && !n.internal && n.family === 'IPv4').map(n => n!.address);
  const hosts = new Set(['127.0.0.1', 'localhost', ...(allowLan ? addresses : [])]);
  const documents = new Map<string, Promise<OpenResult>>();
  const coverCache = new Map<string, Promise<Awaited<ReturnType<typeof bookCover>>>>();
  const epubCache = new Map<string, Promise<JSZip>>();
  const streams = new Set<ServerResponse>();
  const fontFiles = new Map<string, string>();
  let fontCatalog: Promise<Array<{ family: string; faces: Array<{ id: string; style: 'normal' | 'italic'; weight: number }> }>> | undefined;
  const assetsDir = [
    path.join(import.meta.dirname, 'public'),
    path.join(import.meta.dirname, '../web/public'),
    path.resolve('dist/src/web/public'),
  ].find(p => existsSync(path.join(p, 'app.js')));
  if (!assetsDir) throw new Error('Browser assets are missing. Run npm run build first.');
  let originPort = 0;
  let previousState = '';
  const broadcast = (data: unknown) => { for (const res of streams) res.write(`data: ${JSON.stringify(data)}\n\n`); };

  async function book(id: string): Promise<OpenResult> {
    if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(404, 'Book not found.');
    const entry = (await loadLibrary())[id];
    if (!entry) throw new HttpError(404, 'Book not found. Import it into batreader first.');
    let opened = documents.get(id);
    if (!opened) {
      if (documents.size >= 6) documents.delete(documents.keys().next().value!);
      opened = openForReading(id, entry.url).then(result => {
        result.doc.meta.title ||= entry.title;
        return result;
      }).catch(e => { documents.delete(id); throw e; });
      documents.set(id, opened);
    }
    return opened;
  }

  async function state() {
    const [prefs, progress] = await Promise.all([loadPrefs(), loadAllProgress()]);
    return { prefs: { theme: prefs.theme && THEMES[prefs.theme] ? prefs.theme : DEFAULT_THEME_NAME, farsi: prefs.farsi ?? (await loadConfig()).dict.farsi }, progress };
  }

  async function systemFonts() {
    fontCatalog ??= (async () => {
      const available = await listSystemFontFaces();
      if (!available) return [];
      const families = new Map<string, { family: string; faces: Array<{ id: string; style: 'normal' | 'italic'; weight: number }> }>();
      for (const face of available) {
        const key = face.family.toLocaleLowerCase();
        let entry = families.get(key);
        if (!entry) { entry = { family: face.family, faces: [] }; families.set(key, entry); }
        const id = createHash('sha256').update(`${face.family}\0${face.file}\0${face.style}\0${face.weight}`).digest('hex').slice(0, 32);
        fontFiles.set(id, face.file);
        entry.faces.push({ id, style: face.style, weight: face.weight });
      }
      return [...families.values()].sort((a, b) => a.family.localeCompare(b.family));
    })();
    return fontCatalog;
  }

  function sameOrigin(req: IncomingMessage): boolean {
    if (!req.headers.origin) return !req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(String(req.headers['sec-fetch-site']));
    return req.headers.origin === `${tls ? 'https' : 'http'}://${req.headers.host}`;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const requestController = new AbortController();
    res.once('close', () => { if (!res.writableEnded) requestController.abort(); });
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    const host = req.headers.host;
    const parsedHost = host?.match(/^([a-zA-Z0-9.-]+):(\d+)$/);
    if (!parsedHost || !hosts.has(parsedHost[1]) || Number(parsedHost[2]) !== originPort) throw new HttpError(403, 'Unrecognized host. Use the address printed by batreader.');
    if (!sameOrigin(req)) throw new HttpError(403, 'Cross-origin requests are not allowed.');
    const url = new URL(req.url ?? '/', `${tls ? 'https' : 'http'}://${host}`);
    const route = url.pathname;
    const method = req.method ?? 'GET';
    if (method === 'GET' && ['/', '/app.js', '/app.css', '/favicon.ico'].includes(route)) {
      if (route === '/favicon.ico') { res.writeHead(204).end(); return; }
      const name = route === '/' ? 'index.html' : route.slice(1);
      res.setHeader('content-type', name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
      res.end(await readFile(path.join(assetsDir!, name))); return;
    }
    if (method === 'POST' && route === '/api/pair') {
      const input = await jsonBody(req);
      const token = auth.pair(text(input.code, 100), req.socket.remoteAddress ?? 'local');
      if (!token) throw new HttpError(429, 'Pairing code was not accepted. Check the terminal and try again in a minute.');
      res.setHeader('set-cookie', cookie(token, !!tls));
      json(res, { paired: true }); return;
    }
    if (!auth.authorized(req.headers.cookie)) throw new HttpError(401, 'Pair this device using the code shown in the terminal.');
    if (method === 'POST' && route === '/api/logout') {
      auth.revoke(req.headers.cookie); res.setHeader('set-cookie', cookie('', !!tls, 0)); json(res, { paired: false }); return;
    }
    if (method === 'GET' && route === '/api/bootstrap') { json(res, { ...(await state()), themes: THEMES, lan: allowLan }); return; }
    if (method === 'GET' && route === '/api/fonts') {
      const families = await systemFonts();
      const requestedFamily = url.searchParams.get('family')?.trim().toLocaleLowerCase();
      json(res, requestedFamily ? families.filter(font => font.family.toLocaleLowerCase() === requestedFamily) : families);
      return;
    }
    const fontMatch = route.match(/^\/api\/fonts\/([a-f\d]{32})$/i);
    if (method === 'GET' && fontMatch) {
      const file = fontFiles.get(fontMatch[1]!);
      if (!file) throw new HttpError(404, 'This system font is no longer available. Reload the font list and try again.');
      const extension = path.extname(file).toLowerCase();
      res.setHeader('content-type', extension === '.otf' ? 'font/otf' : extension === '.woff' ? 'font/woff' : extension === '.woff2' ? 'font/woff2' : extension === '.ttc' ? 'font/collection' : 'font/ttf');
      res.setHeader('cache-control', 'private, max-age=86400');
      const font = createReadStream(file);
      font.once('error', () => { if (res.headersSent) res.destroy(); else json(res, { error: 'The system font could not be read.' }, 500); });
      font.pipe(res);
      return;
    }
    if (method === 'GET' && route === '/api/events') {
      if (streams.size >= 64) throw new HttpError(503, 'Too many live reader connections. Close an unused tab.');
      res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`data: ${JSON.stringify(await state())}\n\n`);
      streams.add(res); req.on('close', () => streams.delete(res)); return;
    }
    if (method === 'GET' && route === '/api/library') {
      await flushLibraryWrites();
      const [library, progress] = await Promise.all([loadLibrary(), loadAllProgress()]);
      json(res, Object.values(library).sort((a, b) => Math.max(b.lastOpenedAt, progress[b.bookId]?.updatedAt ?? 0) - Math.max(a.lastOpenedAt, progress[a.bookId]?.updatedAt ?? 0)).map(e => ({
        bookId: e.bookId, title: e.title ?? 'Untitled book', author: e.author, format: e.format, sections: e.sections,
        lastOpenedAt: e.lastOpenedAt, progress: progress[e.bookId], cover: ['epub', 'pdf'].includes(e.format),
      }))); return;
    }
    const mediaMatch = route.match(/^\/api\/books\/([\w-]+)\/media\/([\w-]+)$/);
    if (method === 'GET' && mediaMatch) {
      const [, id, assetId] = mediaMatch;
      const opened = await book(id!);
      const image = opened.doc.sections.flatMap(section => section.images ?? []).find(item => item.id === assetId);
      if (!image?.resource || !isBookImageType(image.mediaType)) throw new HttpError(404, 'Book image not found.');
      const contentDir = path.join(cacheDir(), 'content', id!);
      if (image.resource.startsWith('pdf-images/')) {
        const relative = path.posix.normalize(image.resource);
        if (relative !== image.resource || relative.startsWith('../')) throw new HttpError(404, 'Book image not found.');
        const bytes = await readPdfImage(contentDir, relative, image.crop).catch(() => {
          throw new HttpError(404, 'This PDF image could not be loaded.');
        });
        res.setHeader('content-type', image.mediaType);
        res.setHeader('content-length', String(bytes.length));
        res.setHeader('cache-control', 'private, max-age=86400');
        res.end(bytes); return;
      }
      let archive = epubCache.get(id!);
      if (!archive) {
        archive = JSZip.loadAsync(await readFile(path.join(contentDir, 'raw.bin')));
        epubCache.set(id!, archive);
      }
      const zip = await archive;
      const file = zip.files[image.resource];
      if (!file || file.dir) throw new HttpError(404, 'Book image not found.');
      const bytes = await readZipEntry(file, 24 * 1024 * 1024);
      res.setHeader('content-type', image.mediaType);
      res.setHeader('content-length', String(bytes.length));
      res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      res.setHeader('cache-control', 'private, max-age=86400');
      res.end(bytes); return;
    }
    if (method === 'PATCH' && route === '/api/prefs') {
      const input = await jsonBody(req);
      if (input.theme !== undefined && (typeof input.theme !== 'string' || !THEMES[input.theme])) throw new HttpError(400, 'Choose an available theme.');
      if (input.farsi !== undefined && typeof input.farsi !== 'boolean') throw new HttpError(400, 'Persian mode must be on or off.');
      await savePrefs({ ...(typeof input.theme === 'string' ? { theme: input.theme } : {}), ...(typeof input.farsi === 'boolean' ? { farsi: input.farsi } : {}) });
      const current = await state(); broadcast(current); json(res, current.prefs); return;
    }
    if (method === 'POST' && route === '/api/import') {
      let name: string;
      try { name = path.basename(decodeURIComponent(String(req.headers['x-file-name'] ?? ''))); }
      catch { throw new HttpError(400, 'Invalid file name.'); }
      const extension = path.extname(name).toLowerCase();
      if (!SUPPORTED.has(extension)) throw new HttpError(400, 'Choose an EPUB, PDF, TXT, Markdown, or HTML book.');
      const bytes = await body(req, 80 * 1024 * 1024);
      if (!bytes.length) throw new HttpError(400, 'The selected file is empty.');
      const id = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
      const dir = await ensureDir(path.join(cacheDir(), 'content', id));
      const source = path.join(dir, `book${extension}`);
      await writeFile(path.join(dir, 'raw.bin'), bytes);
      await writeContentCacheFile(dir, { effectiveUrl: source, requestUrl: source, title: path.parse(name).name });
      await upsertLibrary({ bookId: id, url: source, title: path.parse(name).name, format: extension.slice(1), sizeBytes: bytes.length });
      documents.delete(id); coverCache.delete(id); epubCache.delete(id);
      broadcast({ libraryChanged: true }); json(res, { bookId: id }); return;
    }
    const match = route.match(/^\/api\/books\/([\w-]+)(?:\/(cover|progress|lookup|lookup-online|pronunciation|farsi|explain|vocabulary))?$/);
    if (match) {
      const [, id, action] = match;
      if (action === 'cover' && method === 'GET') {
        const entry = (await loadLibrary())[id];
        if (!entry) throw new HttpError(404, 'Book not found.');
        if (!coverCache.has(id)) {
          if (coverCache.size >= 100) coverCache.delete(coverCache.keys().next().value!);
          coverCache.set(id, bookCover(id, entry.format));
        }
        const cover = await coverCache.get(id);
        if (!cover) { res.writeHead(204).end(); return; }
        res.setHeader('content-type', cover.type); res.setHeader('cache-control', 'private, max-age=3600'); res.end(cover.bytes); return;
      }
      const opened = await book(id);
      const doc = opened.doc;
      if (!action && method === 'GET') {
        const progress = await loadProgress(id);
        json(res, { doc: publicDocument(doc), fingerprint: opened.fingerprint,
          progress: progress ? { ...progress, location: portableLocation(doc, progress.location), bookmarks: progress.bookmarks?.map(b => ({ ...b, ...portableLocation(doc, b) })) } : undefined }); return;
      }
      if (action === 'progress' && method === 'PUT') {
        const input = await jsonBody(req);
        const expected = integer(input.revision, 0, Number.MAX_SAFE_INTEGER);
        const location = validateLocation(input.location, opened);
        const previous = await loadProgress(id);
        const bookmarks = input.bookmarks === undefined ? previous?.bookmarks : validateBookmarks(input.bookmarks, opened);
        const rec = await saveProgress({ bookId: id, format: doc.format, fingerprint: opened.fingerprint, location, bookmarks, ...readingStats(doc, location),
          writer: `web-${text(input.writer, 100)}`, updatedAt: Date.now() }, expected);
        broadcast({ progress: { [id]: rec } }); json(res, rec); return;
      }
      const audio = action === 'pronunciation' && method === 'GET';
      if (audio || (['lookup', 'lookup-online', 'farsi', 'explain', 'vocabulary'].includes(action ?? '') && method === 'POST')) {
        const query = url.searchParams;
        const input: Record<string, unknown> = audio ? {
          sectionIdx: Number(query.get('sectionIdx') ?? NaN), block: Number(query.get('block') ?? NaN),
          offset: Number(query.get('offset') ?? NaN), phrase: query.get('phrase') === 'true', baseWord: query.get('baseWord') ?? undefined,
        } : await jsonBody(req);
        const section = doc.sections[integer(input.sectionIdx, 0, doc.sections.length - 1)];
        const block = readingText(section.blocks[integer(input.block, 0, section.blocks.length - 1)]);
        const offset = integer(input.offset, 0, Math.max(0, block.length - 1));
        const tokens = [...block.matchAll(/\S+/g)];
        const index = tokens.findIndex(m => m.index <= offset && offset < m.index + m[0].length);
        const token = tokens[index];
        if (!token) throw new HttpError(400, 'Select a word in the book.');
        const original = cleanWordToken(token[0]);
        if (!original || original.length > 100) throw new HttpError(400, 'Select a word of at most 100 characters.');
        const cfg = await loadConfig();
        const neighbors = { prev: tokens[index - 1]?.[0], next: tokens[index + 1]?.[0] };
        const source = await lookupLocal(original, cfg.dict, neighbors);
        // All actions, including Listen and Save, must resolve the same entry.
        // Only follow a link supplied by the dictionary for this book token.
        let word = original;
        if (input.baseWord !== undefined) {
          const target = text(input.baseWord, 100);
          const links = wordLinks(original, source.result.entry, await readCachedFarsi(original.toLowerCase()));
          if (!links.some(link => link.word === target)) throw new HttpError(400, 'Reopen the original word and choose a linked meaning.');
          word = target;
        } else if (input.phrase === true) {
          word = source.result.phraseCandidates[0] ?? original;
        }
        if (audio) {
          const clip = await loadPronunciation(word, cfg.dict, requestController.signal).catch(() => null);
          if (!clip) throw new HttpError(404, 'No recording available for this word.');
          sendPronunciation(req, res, clip.bytes); return;
        }
        if (action === 'farsi') {
          const farsi = await fetchFarsi(word.toLowerCase(), cfg.dict, requestController.signal);
          json(res, { farsi }); return;
        }
        const local = word === original ? source : await lookupLocal(word, cfg.dict);
        let selected = local.result;
        if (action === 'lookup-online' && cfg.dict.online && local.onlineWord) {
          const online = await lookupOnline(local.onlineWord, cfg.dict, requestController.signal);
          if (online.entry || !selected.entry) selected = { ...online, phraseCandidates: local.result.phraseCandidates };
        } else if ((action === 'explain' || action === 'vocabulary') && !selected.entry) {
          selected = await lookup(word, cfg.dict);
        }
        const sentence = sentenceForOccurrence(block, tokens.slice(0, index).filter(t => cleanWordToken(t[0]).toLowerCase() === original.toLowerCase()).length, original) ?? block.slice(0, 400);
        if (action === 'explain') { json(res, await explainInContext(word, selected.entry, sentence, cfg)); return; }
        if (action === 'vocabulary') {
          const sense = selected.entry?.senses[integer(input.sense ?? 0, 0, Math.max(0, (selected.entry?.senses.length ?? 1) - 1))];
          if (!sense || !selected.entry) throw new HttpError(400, 'A dictionary definition is needed before saving.');
          const saved = await saveVocabEntry({ word, lemma: selected.entry.lemma, definition: sense.definition, sensePos: sense.pos, sentence, bookTitle: doc.meta.title, location: `Section ${Number(input.sectionIdx) + 1}`, note: text(input.note ?? '', 4000) });
          broadcast({ vocabularyChanged: true }); json(res, saved); return;
        }
        if (action === 'lookup-online') {
          json(res, { word, sentence, result: selected, pendingOnline: false }); return;
        }
        const prefs = await loadPrefs();
        const farsiEnabled = prefs.farsi ?? cfg.dict.farsi;
        const cachedFarsi = farsiEnabled ? await readCachedFarsi(word.toLowerCase()) : null;
        const pendingOnline = cfg.dict.online && Boolean(local.onlineWord);
        json(res, { word, sentence, result: selected, pendingOnline, audioEnabled: cfg.dict.audio !== false, farsi: cachedFarsi ?? null, farsiPending: farsiEnabled && cachedFarsi === undefined }); return;
      }
    }
    if (method === 'GET' && route === '/api/vocabulary') { json(res, await loadVocabulary()); return; }
    if (method === 'PATCH' && route.startsWith('/api/vocabulary/')) {
      const input = await jsonBody(req);
      if (!await setVocabNote(route.slice('/api/vocabulary/'.length), text(input.note, 4000))) throw new HttpError(404, 'Saved word not found.');
      broadcast({ vocabularyChanged: true }); json(res, { saved: true }); return;
    }
    throw new HttpError(404, 'This page could not be found.');
  }

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res).catch(error => {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof ProgressConflict) { json(res, { error: error.message, current: error.current }, 409); return; }
      if (error instanceof HttpError) { json(res, { error: error.message }, error.status); return; }
      console.error('batreader web:', error instanceof Error ? error.message : error);
      json(res, { error: 'The host could not complete this request. Check the terminal and try again.' }, 500);
    });
  };
  const server = tls ? httpsServer(tls, listener) : httpServer(listener);
  server.requestTimeout = 60_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 4317, allowLan ? '0.0.0.0' : '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  originPort = typeof address === 'object' && address ? address.port : options.port ?? 4317;
  let checking = false;
  const watcher = setInterval(() => {
    if (checking || !streams.size) return;
    checking = true;
    void state().then(current => {
      const serialized = JSON.stringify(current);
      if (serialized !== previousState) { previousState = serialized; broadcast(current); }
      else for (const res of streams) res.write(': connected\n\n');
    }).catch(() => undefined).finally(() => { checking = false; });
  }, 1_000);
  watcher.unref();
  const protocol = tls ? 'https' : 'http';
  return {
    server, pairingCode: auth.pairingCode,
    url: `${protocol}://127.0.0.1:${originPort}`,
    lanUrls: allowLan ? addresses.map(ip => `${protocol}://${ip}:${originPort}`) : [],
    close: async () => {
      clearInterval(watcher);
      for (const res of streams) res.end();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

function sendPronunciation(req: IncomingMessage, res: ServerResponse, bytes: Uint8Array): void {
  res.setHeader('content-type', 'audio/mpeg');
  res.setHeader('accept-ranges', 'bytes');
  // Mobile browsers often probe just the first two bytes before playback.
  const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  if (!range) { res.end(bytes); return; }
  const start = Number(range[1]);
  const end = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
  if (start > end) { res.writeHead(416, { 'content-range': `bytes */${bytes.length}` }).end(); return; }
  res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${bytes.length}`, 'content-length': end - start + 1 });
  res.end(bytes.subarray(start, end + 1));
}

function cookie(token: string, secure: boolean, age = 43_200): string {
  return `batreader=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
}

function publicDocument(doc: ReaderDocument): ReaderDocument {
  return {
    ...doc,
    meta: { title: doc.meta.title, author: doc.meta.author },
    sections: doc.sections.map(section => ({
      ...section,
      ...(section.images ? { images: section.images.map(({ resource: _resource, crop: _crop, ...image }) => image) } : {}),
    })),
  };
}

function isBookImageType(type: string): boolean {
  return ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml'].includes(type);
}

function readZipEntry(file: JSZip.JSZipObject, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = file.nodeStream();
    let size = 0;
    let settled = false;
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        settled = true;
        (stream as unknown as { destroy(): void }).destroy();
        reject(new HttpError(413, 'This book image exceeds the 24 MB image limit.'));
      } else chunks.push(chunk);
    });
    stream.on('error', error => { if (!settled) reject(error); });
    stream.on('end', () => { if (!settled) resolve(Buffer.concat(chunks)); });
  });
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'This file or request exceeds the size limit (books: 80 MB).');
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    limit -= chunk.length;
    if (limit < 0) throw new HttpError(413, 'This file or request exceeds the size limit (books: 80 MB).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Expected JSON.');
  try {
    const value = JSON.parse((await body(req, 64 * 1024)).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Invalid JSON request.'); }
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new HttpError(400, `Expected text of at most ${max} characters.`);
  return value;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new HttpError(400, 'Invalid reading position or revision.');
  return value;
}
function validateLocation(value: unknown, opened: OpenResult): ProgressLocation {
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Missing reading position.');
  const input = value as Record<string, unknown>;
  const sectionIdx = integer(input.sectionIdx, 0, opened.doc.sections.length - 1);
  const section = opened.doc.sections[sectionIdx];
  const anchor = input.anchor as Record<string, unknown> | undefined;
  if (!anchor || !section.blocks.length) {
    if (section.blocks.length) throw new HttpError(400, 'Missing text anchor.');
    return { sectionIdx, sectionId: section.stableId, lineOff: 0, anchor: { block: 0, offset: 0 } };
  }
  const block = integer(anchor.block, 0, section.blocks.length - 1);
  const offset = integer(anchor.offset, 0, readingText(section.blocks[block]).length);
  return { sectionIdx, sectionId: section.stableId, lineOff: 0, anchor: { block, offset } };
}
function validateBookmarks(value: unknown, opened: OpenResult): NonNullable<ProgressRecord['bookmarks']> {
  if (!Array.isArray(value) || value.length > 50) throw new HttpError(400, 'Keep at most 50 bookmarks per book.');
  return value.map(input => {
    if (!input || typeof input !== 'object') throw new HttpError(400, 'Invalid bookmark.');
    const location = validateLocation(input, opened);
    return { ...location, sectionId: location.sectionId!, label: text(input.label ?? '', 160), createdAt: integer(input.createdAt, 0, Number.MAX_SAFE_INTEGER) };
  });
}
