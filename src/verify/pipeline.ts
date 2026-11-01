/**
 * Availability verification pipeline.
 * Probe → sniff → validate → classify, all bounded and non-fatal.
 * Statuses carry confidence; uncertainty is UNVERIFIED, never a guess.
 */

import { guardedFetch, probeHead, GuardError } from '../content/fetch.js';
import { extractHtml } from '../content/extract.js';
import { sniff, looksLikeEpubZip, type FileKind } from './sniff.js';
import { classifyPage } from './page-classify.js';
import { withDomainSlot } from './ratelimit.js';
import { verifyCacheGet, verifyCachePut } from './cache.js';
import type { AvailabilityRecord, VerifyOptions, ContentKind } from './types.js';
import type { SearchResult } from '../rank/types.js';

export interface VerifyResult {
  record: AvailabilityRecord;
  headSlice?: Uint8Array;
  rawBody?: Uint8Array;
  contentType?: string;
  status: number;
}

const BOT_MARKERS = /(just a moment|enable javascript and cookies|cf-browser-verification|attention required|checking your browser|verify you are human|ddos protection)/i;

export async function verifyResult(frame: SearchResult, opts: VerifyOptions): Promise<VerifyResult> {
  const cached = await verifyCacheGet(frame.url, opts);
  if (cached) return cached;

  let out: VerifyResult;
  try {
    out = await withDomainSlot(frame.url, () => verifyOne(frame, opts));
  } catch {
    out = recResult(frame.url, 'UNVERIFIED', 'could_not_verify', 'network_error', frame.url, [], ['link'], 'unknown');
  }
  await verifyCachePut(frame.url, out, opts);
  return out;
}

async function verifyOne(frame: SearchResult, opts: VerifyOptions): Promise<VerifyResult> {
  let head;
  try {
    head = await probeHead(frame.url, opts.probeCapBytes, opts.timeoutMs);
  } catch (e) {
    const code = e instanceof GuardError ? e.code : 'network';
    const ev =
      code === 'private_host' ? 'ssrf_blocked_private_host'
      : code === 'timeout' ? 'probe_timeout'
      : code === 'too_many_redirects' ? 'redirect_loop'
      : code === 'dns_error' ? 'dns_error'
      : 'network_error';
    return recResult(finalOf(frame), 'UNVERIFIED', 'could_not_verify', ev, finalOf(frame), [], ['link'], 'unknown');
  }

  const ev: string[] = [];
  if (head.kind === 'GET') ev.push('ranged_probe');
  ev.push(`http_${head.status}`);
  ev.push(`ct ${(head.contentType ?? 'none').split(';')[0]}`);
  if (head.status === 206) ev.push('range_ack');

  if (head.status >= 400 && !(head.status === 416 && head.bytes.length > 0)) {
    ev.push(`status_${head.status}`);
    return recResult(finalOf(frame), 'UNAVAILABLE', 'could_not_verify', ev.join(' · '), finalOf(frame), [], ['link'], 'unknown', head.status, head.bytes);
  }

  if (head.bytes.length > 0 && BOT_MARKERS.test(text(head.bytes, 2048)) && (head.status === 403 || head.status === 503 || /^text\/html/.test(head.contentType ?? ''))) {
    ev.push('bot_challenge');
    return recResult(finalOf(frame), 'UNVERIFIED', 'could_not_verify', ev.join(' · '), finalOf(frame), [], ['link'], 'unknown', head.status, head.bytes);
  }

  const kind = sniff(head.bytes.length ? head.bytes : undefined, head.contentType);
  ev.push(`sniff ${kind}`);

  if (kind === 'pdf' || kind === 'epub' || kind === 'zip' || kind === 'djvu') {
    return await verifyFileLike(kind, head, opts, ev, frame);
  }
  return await verifyHtmlLike(kind, head, opts, ev, frame);
}

/* ---------- file-like resources ---------- */

async function verifyFileLike(kind: FileKind, head: Awaited<ReturnType<typeof probeHead>>, opts: VerifyOptions, ev: string[], frame: SearchResult): Promise<VerifyResult> {
  const size = head.contentLength ?? head.bytes.length;
  ev.push(`size_hint ${size ?? 'unknown'}`);

  // Too big to validate now → honest partial: file exists, structure unverified.
  if (size !== undefined && size > opts.downloadCapBytes) {
    ev.push(`exceeds_download_cap_${opts.downloadCapBytes}`);
    return recResult(finalOf(frame), 'DIRECT_DOWNLOAD', 'partial', ev.join(' · '), finalOf(frame),
      [{ kind: 'DIRECT_DOWNLOAD', format: kind }], [kind], 'unknown', head.status, head.bytes);
  }

  const body = await fullBody(head, frame.url, opts);
  const fkind = sniff(body.length ? body : undefined, head.contentType);
  if (fkind === 'binary' || fkind === 'unknown') {
    ev.push('body_not_file_content');
    return recResult(finalOf(frame), 'UNAVAILABLE', 'could_not_verify', ev.join(' · '), finalOf(frame), [], [], 'other_link', head.status, body);
  }

  if (fkind === 'epub' || looksLikeEpubZipSafe(body)) {
    const epub = await validateEpub(body);
    if (!epok(epub)) {
      ev.push('epub_malformed');
      return recResult(finalOf(frame), 'UNAVAILABLE', 'verified', ev.join(' · '), finalOf(frame), [], ['epub'], 'unknown', head.status, body);
    }
    ev.push(`epub ok · title "${epub.meta?.title ?? '?'}"`);
    if (epub.targetWords >= 2500) {
      return recResult(finalOf(frame), 'DIRECT_DOWNLOAD', 'verified', ev.join(' · '), finalOf(frame), [{ kind: 'IN_APP_READABLE', format: 'epub' }, { kind: 'DIRECT_DOWNLOAD', format: 'epub' }], ['epub'], 'full_book', head.status, body);
    }
    ev.push(`epub_text_small ${epub.targetWords}`);
    return recResult(finalOf(frame), 'DIRECT_DOWNLOAD', 'partial', ev.join(' · '), finalOf(frame), [{ kind: 'DIRECT_DOWNLOAD', format: 'epub' }], ['epub'], 'partial', head.status, body);
  }

  if (fkind === 'pdf') {
    const pdf = await validatePdf(body);
    if (!pdf.ok) {
      ev.push('pdf_malformed');
      return recResult(finalOf(frame), 'UNAVAILABLE', 'verified', ev.join(' · '), finalOf(frame), [], ['pdf'], 'unknown', head.status, body);
    }
    ev.push(`pdf pages~${pdf.pages} words ${pdf.words}`);
    const scanned = pdf.pages > 0 && pdf.words / pdf.pages < 60;
    const fmt = scanned ? { format: 'pdf', note: 'likely scanned; OCR needed' } : { format: 'pdf', note: undefined };
    if (pdf.words < 200) {
      ev.push('no_text_layer');
      return recResult(finalOf(frame), scanned ? 'PARTIAL_PREVIEW' : 'UNAVAILABLE', 'partial', ev.join(' · '), finalOf(frame),
        [{ kind: 'EXTERNAL_READER', format: 'pdf', note: 'scanned pdf' }], ['pdf'], scanned ? 'partial' : 'unknown', head.status, body);
    }
    const am: import('./types.js').AccessMethod[] = [{ kind: 'DIRECT_DOWNLOAD', ...fmt, note: (fmt as { note?: string }).note }];
    if (!scanned) am.unshift({ kind: 'IN_APP_READABLE' as const, format: 'pdf' });
    return recResult(finalOf(frame), 'DIRECT_DOWNLOAD', 'verified', ev.join(' · '), finalOf(frame), am, ['pdf'], scanned ? 'partial' : 'full_book', head.status, body);
  }

  // djvu / other binary: recognized but not in-app readable
  ev.push('format_not_supported');
  return recResult(finalOf(frame), 'DIRECT_DOWNLOAD', 'partial', ev.join(' · '), finalOf(frame), [{ kind: 'EXTERNAL_READER', format: fkind }], [fkind], 'unknown', head.status, body);
}

/* ---------- HTML resources ---------- */

async function verifyHtmlLike(_kindHint: FileKind, head: Awaited<ReturnType<typeof probeHead>>, opts: VerifyOptions, ev: string[], frame: SearchResult): Promise<VerifyResult> {
  // Classification wants up to 2 MB of HTML. The head slice may already carry it.
  let body = head.bytes;
  if (head.contentLength !== undefined && head.contentLength > body.length && body.length < 2 * 1024 * 1024) {
    const r = await guardedFetch(head.finalUrl || frame.url, { maxBytes: 2 * 1024 * 1024, timeoutMs: opts.timeoutMs });
    body = r.bytes;
    ev.push(`full_read ${body.length}B trunc:${r.truncated}`);
  } else {
    ev.push(`head_read ${body.length}B`);
  }

  const html = text(body, 4 * 1024 * 1024);
  if (!body.length) {
    ev.push('empty_body');
    return recResult(finalOf(frame), 'UNAVAILABLE', 'could_not_verify', ev.join(' · '), finalOf(frame), [], [], 'unknown', head.status, body);
  }

  const extracted = extractHtml(html);
  const cls = classifyPage(extracted, html);
  ev.push(...cls.evidence);

  const status: import('./types.js').AvailabilityStatus = cls.gated ? 'RESTRICTED'
    : cls.kind === 'full_book' ? (cls.webReader ? 'FULL_TEXT' : 'ONLINE_READER')
    : cls.kind === 'partial' ? 'PARTIAL_PREVIEW'
    : cls.kind === 'metadata_only' ? (purchaseLike(html) ? 'RESTRICTED' : 'UNAVAILABLE')
    : cls.fileLinks.length ? 'ONLINE_READER'
    : 'UNAVAILABLE';

  const methods: import('./types.js').AccessMethod[] = [];
  if (status === 'FULL_TEXT' || status === 'ONLINE_READER') methods.push({ kind: 'IN_APP_READABLE', format: 'html' });
  for (const f of cls.fileLinks.slice(0, 3)) methods.push(f.format === 'epub' ? { kind: 'DIRECT_DOWNLOAD', format: 'epub' } : { kind: 'EXTERNAL_READER', format: f.format });
  if (cls.gated) methods.push({ kind: 'GATED', note: 'login/payment detected' });

  const contentKind: ContentKind = status === 'PARTIAL_PREVIEW' ? 'partial' : status === 'FULL_TEXT' || status === 'ONLINE_READER' ? 'full_book' : cls.kind === 'metadata_only' ? 'metadata_only' : 'other_link';
  const formats = [...new Set(['html', ...cls.fileLinks.map((f) => f.format)])];
  return recResult(finalOf(frame), status, 'verified', ev.join(' · '), finalOf(frame), methods, formats, contentKind, head.status, body);
}

/* ---------- helpers ---------- */

function finalOf(frame: SearchResult): string { return frame.url; }
function fullUrlOf(head: { finalUrl: string }, fallback: string): string { return head.finalUrl || fallback; }
function text(b: Uint8Array, n: number): string { return new TextDecoder('utf-8', { fatal: false }).decode(b.slice(0, n)); }
function purchaseLike(html: string): boolean { return /add to (cart|basket)|buy now|checkout/i.test(html); }
function looksLikeEpubZipSafe(body: Uint8Array): boolean {
  try {
    return body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03; // zip magic present
  } catch { return false; }
}
function epok(e: { ok: boolean }): boolean { return e.ok; }

async function fullBody(head: Awaited<ReturnType<typeof probeHead>>, url: string, opts: VerifyOptions): Promise<Uint8Array> {
  if (head.bytes.length >= opts.probeCapBytes || (head.contentLength ?? 0) > head.bytes.length) {
    const r = await guardedFetch(head.finalUrl || url, { maxBytes: opts.downloadCapBytes, timeoutMs: opts.timeoutMs * 4 });
    return r.bytes;
  }
  return head.bytes;
}

function recResult(url: string, status: import('./types.js').AvailabilityStatus, confidence: import('./types.js').Confidence, evidence: string, canonicalUrl: string, accessMethods: import('./types.js').AccessMethod[], formats: string[], contentKind: ContentKind, status2?: number, _body?: Uint8Array): VerifyResult {
  const record: AvailabilityRecord = {
    status, accessMethods, formats, contentKind, confidence, canonicalUrl,
    checkedAt: Date.now(), evidence: [evidence],
  };
  return { record, status: status2 ?? 0, contentType: undefined };
}

/* lazy heavy imports so plain HTML pages never pay for them */
async function validateEpub(body: Uint8Array): Promise<{ ok: boolean; meta?: { title?: string; author?: string }; targetWords: number }> {
  try {
    const { validateEpubContent } = await import('./epub.js');
    return await validateEpubContent(body);
  } catch {
    return { ok: false, targetWords: 0 };
  }
}

async function validatePdf(body: Uint8Array): Promise<{ ok: boolean; pages: number; words: number }> {
  try {
    const { validatePdfContent } = await import('./pdf.js');
    return await validatePdfContent(body);
  } catch {
    return { ok: false, pages: 0, words: 0 };
  }
}
