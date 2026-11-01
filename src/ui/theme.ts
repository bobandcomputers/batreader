import chalk from 'chalk';

/**
 * Theme registry — every screen composes `t`; hard-coded hex in components is a review failure.
 * Styles resolve lazily on each access so a runtime theme switch applies on the next render.
 */

export interface Palette {
  text: string;
  secondary: string;
  label: string;
  highlight: string;
  accent: string;
  success: string;
  warning: string;
  error: string;
  rule: string;
  dim: string;
}

export interface Theme {
  name: string;
  description: string;
  scheme: 'dark' | 'light';
  palette: Palette;
}

export const THEMES: Record<string, Theme> = {
  charcoal: {
    name: 'charcoal',
    description: 'dark charcoal · dusty rose + steel blue (default)',
    scheme: 'dark',
    palette: {
      text: '#d6d6d6', secondary: '#8a9ab0', label: '#c98a8a', highlight: '#6f9fbf', accent: '#87bfb8',
      success: '#8cbf8c', warning: '#d4bf7a', error: '#d1796c', rule: '#5a5a5a', dim: '#777777',
    },
  },
  sepia: {
    name: 'sepia',
    description: 'warm paper · candlelight amber',
    scheme: 'dark',
    palette: {
      text: '#e6d9b8', secondary: '#a4946f', label: '#d4a25e', highlight: '#c9b458', accent: '#bfae7e',
      success: '#9db07a', warning: '#d1b06a', error: '#cf7f62', rule: '#6b5f4a', dim: '#8a7d63',
    },
  },
  nord: {
    name: 'nord',
    description: 'cool blue-gray · frost accents',
    scheme: 'dark',
    palette: {
      text: '#d8dee9', secondary: '#7b88a1', label: '#b48ead', highlight: '#88c0d0', accent: '#8fbcbb',
      success: '#a3be8c', warning: '#ebcb8b', error: '#bf616a', rule: '#4c566a', dim: '#6d7686',
    },
  },
  midnight: {
    name: 'midnight',
    description: 'near-black · low-glare for night reading',
    scheme: 'dark',
    palette: {
      text: '#b8b8b8', secondary: '#6b7280', label: '#a78b8b', highlight: '#6b8ba8', accent: '#7fa8a0',
      success: '#7da87d', warning: '#c0ad6e', error: '#b86e63', rule: '#3f3f46', dim: '#565656',
    },
  },
  solar: {
    name: 'solar',
    description: 'solarized dark · classic low-contrast',
    scheme: 'dark',
    palette: {
      text: '#a9b3b3', secondary: '#6e8394', label: '#c4877f', highlight: '#7fa8c9', accent: '#82a7a2',
      success: '#97a961', warning: '#bd9a45', error: '#c96a4a', rule: '#4a555b', dim: '#647478',
    },
  },
  paper: {
    name: 'paper',
    description: 'for light terminals · warm ink on paper',
    scheme: 'light',
    palette: {
      text: '#2b2620', secondary: '#57503f', label: '#8f3a2b', highlight: '#164a72', accent: '#1f615a',
      success: '#2f6a2f', warning: '#7a5c14', error: '#a03d2c', rule: '#b5ac9a', dim: '#6f6a5e',
    },
  },
  contrast: {
    name: 'contrast',
    description: 'for light terminals · maximum-contrast black ink',
    scheme: 'light',
    palette: {
      text: '#000000', secondary: '#222222', label: '#6d0f0f', highlight: '#00376e', accent: '#00564c',
      success: '#14521a', warning: '#6b4e00', error: '#a31515', rule: '#999999', dim: '#444444',
    },
  },
};

const DEFAULT_THEME = 'charcoal';
let activeTheme = DEFAULT_THEME;

export function getThemeName(): string {
  return THEMES[activeTheme] ? activeTheme : DEFAULT_THEME;
}

export function setActiveTheme(name: string): boolean {
  if (!THEMES[name]) return false;
  activeTheme = name;
  return true;
}

/**
 * Best-effort terminal background detection from COLORFGBG ("fg;bg").
 * Light backgrounds report 7 or 15 in the bg field. Unknown → dark (the
 * historical default); a saved user preference always wins over this guess.
 */
export function detectTerminalBg(env: NodeJS.ProcessEnv = process.env): 'dark' | 'light' {
  const fields = (env.COLORFGBG ?? '').split(';');
  for (let i = fields.length - 1; i >= 0; i--) {
    const n = Number.parseInt(fields[i]!, 10);
    if (Number.isFinite(n)) return n === 7 || n === 15 ? 'light' : 'dark';
  }
  return 'dark';
}

let detectedBg: 'dark' | 'light' | 'unknown' = 'unknown';

/** Runtime result of the OSC 11 background query (set at startup). */
export function setDetectedBackground(v: 'dark' | 'light' | 'unknown'): void {
  detectedBg = v;
}

export function getDetectedBackground(): 'dark' | 'light' | 'unknown' {
  return detectedBg;
}

function colorFgbgBackground(env: NodeJS.ProcessEnv): 'dark' | 'light' {
  const fields = (env.COLORFGBG ?? '').split(';');
  for (let i = fields.length - 1; i >= 0; i--) {
    const n = Number.parseInt(fields[i]!, 10);
    if (Number.isFinite(n)) return n === 7 || n === 15 ? 'light' : 'dark';
  }
  return 'dark';
}

export function defaultThemeForTerminal(env: NodeJS.ProcessEnv = process.env): string {
  if (detectedBg !== 'unknown') return detectedBg === 'light' ? 'paper' : 'charcoal';
  return colorFgbgBackground(env) === 'light' ? 'paper' : 'charcoal';
}

/** Pure parser for the OSC 11 reply: 'dark' | 'light' | null (no answer yet). */
export function parseOscBackgroundResponse(chunk: string): 'dark' | 'light' | null {
  const m = chunk.match(/\x1b\]11;rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)/i);
  if (!m) return null;
  const ch = (h: string): number => parseInt(h.length <= 2 ? h + h : h.slice(0, 2), 16) / 255;
  const luma = 0.299 * ch(m[1]!) + 0.587 * ch(m[2]!) + 0.114 * ch(m[3]!);
  return luma > 0.5 ? 'light' : 'dark';
}

/**
 * Ask the terminal for its background color (OSC 11). Works on most emulators
 * even when COLORFGBG is unset. Raw mode is toggled explicitly and restored,
 * and the response is consumed here so it never leaks into the input stream.
 */
export function detectBackgroundOsc(timeoutMs = 300): Promise<'dark' | 'light' | 'unknown'> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY || !process.stdout.isTTY) { resolve('unknown'); return; }
    let done = false;
    let buffer = '';
    let wasRaw = false;
    const finish = (r: 'dark' | 'light' | 'unknown'): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stdin.removeListener('data', onData);
      try { stdin.setRawMode?.(wasRaw); } catch { /* noop */ }
      resolve(r);
    };
    const onData = (d: Buffer): void => {
      buffer += d.toString('utf8');
      const parsed = parseOscBackgroundResponse(buffer);
      if (parsed) finish(parsed);
    };
    const timer = setTimeout(() => finish('unknown'), timeoutMs);
    try { wasRaw = Boolean(stdin.isRaw); stdin.setRawMode?.(true); } catch { /* noop */ }
    stdin.on('data', onData);
    process.stdout.write('\x1b]11;?\x1b\\');
  });
}

type StyleFn = (s: string) => string;

function buildStyles(p: Palette): Record<string, StyleFn> {
  return {
    text: chalk.hex(p.text),
    secondary: chalk.hex(p.secondary),
    label: chalk.hex(p.label).bold,
    highlight: chalk.hex(p.highlight).bold,
    accent: chalk.hex(p.accent),
    success: chalk.hex(p.success),
    warning: chalk.hex(p.warning),
    error: chalk.hex(p.error),
    rule: chalk.hex(p.rule),
    dim: chalk.hex(p.dim),
    dimItalic: chalk.hex(p.secondary).italic,
    now: chalk.inverse.bold,
  };
}

// one style bundle per theme, built once — the proxy is on a hot render path
const stylesCache = new Map<string, Record<string, StyleFn>>();

/** Every property access re-resolves against the active theme — switchable at runtime. */
export const t = new Proxy({} as Record<string, StyleFn>, {
  get(_target, prop: string): StyleFn {
    const name = getThemeName();
    let styles = stylesCache.get(name);
    if (!styles) {
      styles = buildStyles(THEMES[name]!.palette);
      stylesCache.set(name, styles);
    }
    return styles[prop] ?? ((s: string) => s);
  },
});

export const fn = {
  /** labeled ledger row: LABEL    value */
  field(label: string, value: string): string {
    return `${t.label(label.padEnd(9))}${value}`;
  },
  /** thin separator line */
  rule(width: number): string {
    return (t.rule as StyleFn)('·'.repeat(Math.max(8, width)));
  },
  /** silent progress bar: label ▸▸▸··· done/total */
  meter(done: number, total: number, width = 26, label = ''): string {
    const filled = total > 0 ? Math.round((done / total) * width) : 0;
    return `${t.label(label.padEnd(10))}${t.accent('▸'.repeat(filled))}${(t.rule as StyleFn)('·'.repeat(Math.max(0, width - filled)))}  ${t.secondary(`${done}/${total}`)}`;
  },
};

export const sym = {
  fullText: '✓',
  download: '⇣',
  online: '▢',
  preview: '~',
  restricted: '▪',
  unverified: '?',
  dead: '✕',
  caret: '▸',
  bar: '▏',
};

import { AvailabilityStatus } from '../verify/types.js';

export function statusText(status: AvailabilityStatus): string {
  switch (status) {
    case 'FULL_TEXT': return `${t.success(sym.fullText)} ${t.secondary('full text')}`;
    case 'DIRECT_DOWNLOAD': return `${t.accent(sym.download)} ${t.secondary('download')}`;
    case 'ONLINE_READER': return `${t.highlight(sym.online)} ${t.secondary('online')}`;
    case 'PARTIAL_PREVIEW': return `${t.warning(sym.preview)} ${t.secondary('preview')}`;
    case 'RESTRICTED': return `${t.secondary(sym.restricted)} ${t.secondary('restricted')}`;
    case 'UNAVAILABLE': return `${t.error(sym.dead)} ${t.secondary('dead')}`;
    default: return `${t.secondary(sym.unverified)} ${t.secondary('unverified')}`;
  }
}
