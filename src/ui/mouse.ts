/**
 * Mouse support for the reader — Ink has no mouse handling of its own, and raw
 * SGR mouse sequences would otherwise leak into useInput as stray keys ("0",
 * "5", "3"…). The router wraps the stdin Ink is given: mouse sequences are
 * decoded out of the stream before Ink sees them and re-emitted as typed
 * events; everything else passes through untouched, so Ink's key parser and
 * paste handling behave exactly as before. Capture is enabled only while the
 * reader wants the mouse (`m` toggle) — without it terminals send no mouse
 * bytes at all and native text selection works as usual.
 */

import { PassThrough } from 'node:stream';
import type { Readable, Writable } from 'node:stream';

export type MouseKind = 'down' | 'up' | 'wheel-up' | 'wheel-down' | 'motion';

export interface MouseEvent {
  kind: MouseKind;
  /** 0-based column of the pointer. */
  x: number;
  /** 0-based row of the pointer. */
  y: number;
}

export interface MouseRouter {
  /** The stream to hand to ink.render({ stdin }) instead of the real input. */
  readonly stdin: Readable;
  /** Enable/disable terminal mouse capture (button events, SGR encoding). */
  setEnabled(on: boolean): void;
  /** Listen for decoded events; returns an unsubscribe function. */
  subscribe(cb: (e: MouseEvent) => void): () => void;
  /** Stop decoding and detach — used at teardown and when tests reroute. */
  destroy(): void;
}

const ESC = 0x1b;
/** Longest SGR mouse report we will even consider: `\x1b[<b;x;yM` ≈ 16 bytes. */
const SGR_MAX = 32;

type RealInput = Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown; ref?: () => unknown; unref?: () => unknown };
type RealOutput = Writable & { isTTY?: boolean };

export function createMouseRouter(
  input: Readable = process.stdin,
  out: Writable = process.stdout,
): MouseRouter {
  const real = input as RealInput;
  const upstream = new PassThrough() as PassThrough & RealInput;
  // Ink probes setRawMode/ref/unref on the stream it is given — delegate to the
  // real stdin so raw-mode and stream lifetime behave exactly as they did when
  // Ink owned the stream directly.
  upstream.isTTY = Boolean(real.isTTY);
  upstream.setRawMode = (mode) => real.setRawMode?.(mode);
  upstream.ref = () => real.ref?.();
  upstream.unref = () => real.unref?.();

  let enabled = false;
  let stash: Buffer | null = null; // bytes of a possibly unterminated mouse sequence
  let flushTimer: NodeJS.Timeout | null = null;
  const listeners = new Set<(e: MouseEvent) => void>();

  function emit(kind: MouseKind, x: number, y: number): void {
    if (!enabled) return;
    const e: MouseEvent = { kind, x, y };
    for (const cb of listeners) cb(e);
  }

  /** SGR (1006) report: buttons 0-2 click, +32 motion flag, 64/65 wheel. */
  function decodeSgr(seq: string): void {
    const m = /^<(\d+);(\d+);(\d+)([Mm])$/.exec(seq);
    if (!m) return;
    const b = Number(m[1]);
    const x = Math.max(0, Number(m[2]) - 1); // SGR coordinates are 1-based
    const y = Math.max(0, Number(m[3]) - 1);
    if (b & 64) {
      if (b === 64) emit('wheel-up', x, y);
      else if (b === 65) emit('wheel-down', x, y); // 66/67 horizontal wheel: not requested
      return;
    }
    if (b & 32) { emit('motion', x, y); return; }
    emit(m[4] === 'M' ? 'down' : 'up', x, y);
  }

  /** Turn terminal mouse capture on/off (safe to call redundantly). */
  function capture(on: boolean): void {
    const o = out as RealOutput;
    if (!o.isTTY) return;
    // 1000 = button events, 1006 = SGR encoding (exact coordinates instead of
    // legacy byte offsets). With capture on, the terminal stops doing native
    // text selection — that is what the Shift+drag note in the help is for.
    o.write(on ? '\x1b[?1000h\x1b[?1006h' : '\x1b[?1000l\x1b[?1006l');
  }

  function armStashFlush(): void {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (!stash) return;
      // nothing followed in time: not a mouse sequence after all — release the
      // bytes as ordinary input so nothing is ever silently lost
      upstream.write(stash);
      stash = null;
    }, 64);
    flushTimer.unref?.();
  }

  function onData(raw: Buffer | string): void {
    const chunk = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    const buf = stash ? Buffer.concat([stash, chunk]) : chunk;
    stash = null;
    const pass: Buffer[] = [];
    const flushPass = (): void => {
      if (pass.length) { upstream.write(Buffer.concat(pass)); pass.length = 0; }
    };
    let i = 0;
    while (i < buf.length) {
      if (buf[i] !== ESC) {
        let j = i;
        while (j < buf.length && buf[j] !== ESC) j++;
        pass.push(buf.subarray(i, j));
        i = j;
        continue;
      }
      const sgrCandidate = buf[i + 1] === 0x5b && buf[i + 2] === 0x3c; // ESC [ <
      const legacyCandidate = buf[i + 1] === 0x5b && buf[i + 2] === 0x4d; // ESC [ M
      if (sgrCandidate) {
        let j = i + 3;
        let done = -1;
        while (j < buf.length && j - i < SGR_MAX) {
          const b = buf[j]!;
          if (b === 0x4d || b === 0x6d) { done = j; break; } // M | m terminator
          if (b < 0x30 || b > 0x3b) break; // params are digits and ';' only
          j++;
        }
        if (done === -1) {
          flushPass();
          if (j - i >= SGR_MAX) { i = j; continue; } // runaway garbage: dropped
          stash = buf.subarray(i); // could still complete — hold the tail briefly
          armStashFlush();
          break;
        }
        decodeSgr(buf.subarray(i + 2, done + 1).toString('latin1'));
        i = done + 1;
        continue;
      }
      if (legacyCandidate) {
        if (i + 5 >= buf.length) {
          flushPass();
          stash = buf.subarray(i); // 3 raw button/x/y bytes may still follow
          armStashFlush();
          break;
        }
        i += 5; // dropped: we requested SGR, so X10 reports are foreign noise
        continue;
      }
      // any other escape sequence: forward atomically (CSI runs to a final byte
      // in 0x40-0x7E; bare ESC + byte covers the rest) so Ink's parser sees
      // exactly what it would have seen without us
      let j = i + 1;
      if (buf[j] === 0x5b) {
        j++;
        while (j < buf.length && !(buf[j]! >= 0x40 && buf[j]! <= 0x7e)) j++;
      }
      if (j < buf.length) j++;
      pass.push(buf.subarray(i, j));
      i = j;
    }
    flushPass();
  }

  input.on('data', onData);

  return {
    stdin: upstream,
    setEnabled(on: boolean): void {
      if (enabled === on) return;
      enabled = on;
      capture(on);
    },
    subscribe(cb: (e: MouseEvent) => void): () => void {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    destroy(): void {
      input.off('data', onData);
      if (flushTimer) clearTimeout(flushTimer);
      if (enabled) capture(false);
      enabled = false;
      listeners.clear();
      upstream.end();
    },
  };
}

let singleton: MouseRouter | null = null;
let singletonSource: Readable | null = null;

/**
 * Create (or reroute) the process-wide router. The CLI wraps the real stdin
 * once per run; tests call this with their fake streams before rendering, and
 * components then pick the same router up via getMouseRouter().
 */
export function mouseRouter(input: Readable = process.stdin, out: Writable = process.stdout): MouseRouter {
  if (!singleton || singletonSource !== input) {
    singleton?.destroy();
    singleton = createMouseRouter(input, out);
    singletonSource = input;
  }
  return singleton;
}

/** The router the component tree should use, if one was created for this run. */
export function getMouseRouter(): MouseRouter | null {
  return singleton;
}
