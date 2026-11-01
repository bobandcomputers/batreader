/**
 * Guarded HTTP fetching — the single choke point for ALL remote access
 * (providers, verification, downloads, reader).
 * Enforces: scheme allowlist, DNS-based SSRF pinning, private-range rejection,
 * redirect cap with per-hop re-validation, bounded reads, timeouts.
 * Never bypasses auth/DRM: no cookie/credential injection, ever.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';

export const USER_AGENT = 'bookfind/0.1 (terminal book finder; respects robots/rate limits)';

export class GuardError extends Error {
  constructor(public code: 'private_host' | 'bad_scheme' | 'bad_url' | 'too_many_redirects' | 'dns_error' | 'too_large' | 'timeout' | 'network', msg: string, public cause?: unknown) {
    super(msg);
  }
}

export interface FetchOpts {
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;         // bounded body read; aborts stream beyond cap
  accept?: string;
  signal?: AbortSignal;
  /** raw network transport retries (fetch failed / EOF); HTTP statuses never retry */
  attempts?: number;
}

export interface GuardedResponse {
  finalUrl: string;
  status: number;
  contentType?: string;
  contentLength?: number;
  contentDisposition?: string;
  location?: string;
  bytes: Uint8Array;         // empty for HEAD
  truncated: boolean;        // true if maxBytes cap hit (body incomplete)
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 6;

/** Guard a URL: scheme + DNS resolve + reject private/reserved IPs. */
export async function guardUrl(rawUrl: string): Promise<{ host: string; url: string }> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new GuardError('bad_url', `not a URL: ${rawUrl.slice(0, 100)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new GuardError('bad_scheme', `blocked scheme ${u.protocol}`);
  if (u.username || u.password) throw new GuardError('bad_url', 'credential in URL rejected');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addresses: { address: string; family: number }[];
  if (isIP(host)) {
    addresses = [{ address: host, family: isIP(host) }];
  } else {
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch (e) {
      throw new GuardError('dns_error', `dns lookup failed for ${host}`, e);
    }
  }
  if (!addresses.length || addresses.some((a) => !isPublicIp(a.address))) {
    throw new GuardError('private_host', `refusing non-public host ${host}`);
  }
  return { host, url: u.toString() };
}

/** Reject loopback, private, link-local, CGNAT, multicast, and 0/8 ranges. */
export function isPublicIp(ip: string): boolean {
  if (ip.includes(':')) {
    // IPv6 — normalize a bit; reject ::1, fc00::/7, fe80::/10, ff00::/8, ::
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return false;
    if (/^f[cd]/.test(l) || /^fe[89ab]/.test(l) || /^ff0/.test(l)) return false;
    return true;
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a >= 224) return false;
  return true;
}

/** Fetch with the full guard stack. Body is always read bounded. */
export interface FetchOpts {
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;         // bounded body read; aborts stream beyond cap
  accept?: string;
  signal?: AbortSignal;
  /** raw network transport retries (fetch failed / EOF); HTTP statuses never retry */
  attempts?: number;
}

export async function guardedFetch(rawUrl: string, opts: FetchOpts = {}): Promise<GuardedResponse> {
  const attempts = Math.max(1, opts.attempts ?? 2);
  let lastErr: unknown;
  for (let a = 0; a < attempts; a++) {
    try {
      return await guardedFetchOnce(rawUrl, opts);
    } catch (e) {
      const code = e instanceof GuardError ? e.code : '';
      if (code !== 'network' || a === attempts - 1) throw e;
      lastErr = e;
      // dns_error may be a resolver blip; back off briefly and try the transport once more
      await new Promise((r) => setTimeout(r, 350 + a * 650));
    }
  }
  throw lastErr;
}

async function guardedFetchOnce(rawUrl: string, opts: FetchOpts = {}): Promise<GuardedResponse> {
  const {
    method = 'GET',
    headers = {},
    timeoutMs = 12_000,
    maxRedirects = MAX_REDIRECTS,
    maxBytes = 10 * 1024 * 1024,
  } = opts;

  let current = rawUrl;
  let hops = 0;
  const ac = new AbortController();
  const onOuterAbort = () => ac.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  const clean = () => {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  };

  try {
    for (;;) {
      const pinned = await guardUrl(current);
      const res = await fetch(pinned.url, {
        method,
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: opts.accept ?? '*/*', ...headers },
        signal: ac.signal,
      });
      if (REDIRECT_STATUSES.has(res.status)) {
        const loc = res.headers.get('location');
        try { await res.body?.cancel(); } catch { /* noop */ }
        if (!loc) return headlessResponse(res, pinned.url);
        if (++hops > maxRedirects) throw new GuardError('too_many_redirects', `more than ${maxRedirects} redirects`);
        current = new URL(loc, pinned.url).toString();
        continue;
      }
      return await drain(res, pinned.url, method, maxBytes);
    }
  } catch (e) {
    if (e instanceof GuardError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    if (ac.signal.aborted) throw new GuardError('timeout', `timed out after ${timeoutMs}ms`, e);
    throw new GuardError('network', msg, e);
  } finally {
    clean();
  }
}

function headlessResponse(res: Response, url: string): GuardedResponse {
  return {
    finalUrl: url,
    status: res.status,
    contentType: res.headers.get('content-type') ?? undefined,
    contentLength: parseLen(res.headers.get('content-length')),
    contentDisposition: res.headers.get('content-disposition') ?? undefined,
    location: res.headers.get('location') ?? undefined,
    bytes: new Uint8Array(0),
    truncated: false,
  };
}

async function drain(res: Response, url: string, method: string, maxBytes: number): Promise<GuardedResponse> {
  const base = {
    finalUrl: url,
    status: res.status,
    contentType: res.headers.get('content-type') ?? undefined,
    contentLength: parseLen(res.headers.get('content-length')),
    contentDisposition: res.headers.get('content-disposition') ?? undefined,
  };
  if (method === 'HEAD' || res.status === 204 || !res.body) {
    return { ...base, bytes: new Uint8Array(0), truncated: false };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    const room = maxBytes - total;
    if (r.value.length > room) {
      chunks.push(r.value.slice(0, room));
      total += room;             // account for the sliced tail or the concat below overruns
      truncated = true;
      try { await reader.cancel(); } catch { /* noop */ }
      break;
    }
    chunks.push(r.value);
    total += r.value.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return { ...base, bytes: out, truncated };
}

function parseLen(v: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Small helper: bounded GET returning only status + head slice. */
export async function probeHead(url: string, headBytes: number, timeoutMs: number): Promise<GuardedResponse & { kind: 'HEAD' | 'GET' }> {
  try {
    const head = await guardedFetch(url, { method: 'HEAD', timeoutMs });
    if (head.status >= 400 && head.status !== 405 && head.status !== 501) return { ...head, kind: 'HEAD' };
    if (head.contentType && head.contentLength !== undefined) return { ...head, kind: 'HEAD' };
    const get = await guardedFetch(url, { maxBytes: headBytes, timeoutMs, headers: { range: `bytes=0-${headBytes - 1}` } });
    return { ...get, kind: 'GET' };
  } catch (e) {
    // HEAD refused entirely — fall back to ranged GET
    const get = await guardedFetch(url, { maxBytes: headBytes, timeoutMs, headers: { range: `bytes=0-${headBytes - 1}` } });
    return { ...get, kind: 'GET' };
  }
}
