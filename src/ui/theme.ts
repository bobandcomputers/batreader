import chalk from 'chalk';

/**
 * Theme registry — every screen composes `t`; hard-coded hex in components is a review failure.
 * Styles resolve lazily on each access so a runtime theme switch applies on the next render.
 *
 * Themes come in two schemes: dark-terminal themes (light ink) and
 * light-terminal themes (dark ink). There is NO system detection — the user
 * picks a theme and the choice persists; the default is a light theme.
 */

export interface Palette {
  /** the theme's own background — painted over the terminal's default so a
   *  light-terminal theme looks like paper on ANY terminal */
  bg: string;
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
  paper: {
    name: 'paper',
    description: 'warm ink on paper (default)',
    scheme: 'light',
    palette: {
      bg: '#faf6ec',
      text: '#2b2620', secondary: '#57503f', label: '#8f3a2b', highlight: '#164a72', accent: '#1f615a',
      success: '#2f6a2f', warning: '#7a5c14', error: '#a03d2c', rule: '#948a78', dim: '#6f6a5e',
    },
  },
  contrast: {
    name: 'contrast',
    description: 'maximum-contrast black ink',
    scheme: 'light',
    palette: {
      bg: '#ffffff',
      text: '#000000', secondary: '#222222', label: '#6d0f0f', highlight: '#00376e', accent: '#00564c',
      success: '#14521a', warning: '#6b4e00', error: '#a31515', rule: '#909090', dim: '#444444',
    },
  },
  charcoal: {
    name: 'charcoal',
    description: 'dark charcoal · dusty rose + steel blue',
    scheme: 'dark',
    palette: {
      bg: '#1e1e1e',
      text: '#d6d6d6', secondary: '#8a9ab0', label: '#c98a8a', highlight: '#6f9fbf', accent: '#87bfb8',
      success: '#8cbf8c', warning: '#d4bf7a', error: '#d1796c', rule: '#6b6b6b', dim: '#888888',
    },
  },
  sepia: {
    name: 'sepia',
    description: 'candlelight amber',
    scheme: 'dark',
    palette: {
      bg: '#26211a',
      text: '#e6d9b8', secondary: '#a4946f', label: '#d4a25e', highlight: '#c9b458', accent: '#bfae7e',
      success: '#9db07a', warning: '#d1b06a', error: '#cf7f62', rule: '#796c55', dim: '#97896e',
    },
  },
  nord: {
    name: 'nord',
    description: 'cool blue-gray · frost accents',
    scheme: 'dark',
    palette: {
      bg: '#2e3440',
      text: '#d8dee9', secondary: '#919fbb', label: '#ba92b4', highlight: '#88c0d0', accent: '#8fbcbb',
      success: '#a3be8c', warning: '#ebcb8b', error: '#e1848c', rule: '#788092', dim: '#949fac',
    },
  },
  midnight: {
    name: 'midnight',
    description: 'near-black · low-glare for night reading',
    scheme: 'dark',
    palette: {
      bg: '#0a0a0c',
      text: '#b8b8b8', secondary: '#777e8c', label: '#a78b8b', highlight: '#6b8ba8', accent: '#7fa8a0',
      success: '#7da87d', warning: '#c0ad6e', error: '#b86e63', rule: '#616167', dim: '#7b7b7b',
    },
  },
  solar: {
    name: 'solar',
    description: 'solarized dark · classic low-contrast',
    scheme: 'dark',
    palette: {
      bg: '#002b36',
      text: '#a9b3b3', secondary: '#8096a6', label: '#c4877f', highlight: '#7fa8c9', accent: '#82a7a2',
      success: '#97a961', warning: '#bd9a45', error: '#d67458', rule: '#62767a', dim: '#81949a',
    },
  },
};

export const DEFAULT_THEME_NAME = 'paper';
const DEFAULT_THEME = DEFAULT_THEME_NAME;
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
 * The theme split: light-terminal themes first (the default scheme), then
 * dark-terminal ones. The picker lists this order so the two groups read as
 * sections; selection is purely the user's — nothing is auto-detected.
 */
export function themeNamesGrouped(): { light: string[]; dark: string[]; ordered: string[] } {
  const light = Object.keys(THEMES).filter((n) => THEMES[n]!.scheme === 'light');
  const dark = Object.keys(THEMES).filter((n) => THEMES[n]!.scheme === 'dark');
  return { light, dark, ordered: [...light, ...dark] };
}

/** The active theme's background color — painted over the terminal's default. */
export function currentBg(): string {
  return THEMES[getThemeName()]!.palette.bg;
}

type StyleFn = (s: string) => string;

function buildStyles(p: Palette): Record<string, StyleFn> {
  return {
    text: chalk.hex(p.text),
    secondary: chalk.hex(p.secondary),
    label: chalk.hex(p.label).bold,
    heading: chalk.hex(p.text).bold,
    highlight: chalk.hex(p.highlight).bold,
    accent: chalk.hex(p.accent),
    success: chalk.hex(p.success),
    warning: chalk.hex(p.warning),
    error: chalk.hex(p.error),
    rule: chalk.hex(p.rule),
    dim: chalk.hex(p.dim),
    dimItalic: chalk.hex(p.secondary).italic,
    // explicit theme inversion, not `inverse`: the background is painted by
    // the root Box now — an SGR-7 inversion would invert against the
    // TERMINAL's default colors and punch holes in the painted background
    now: chalk.hex(p.bg).bgHex(p.text).bold,
    binding: chalk.hex(p.bg).bgHex(p.label),
    cloth: chalk.hex(p.bg).bgHex(p.accent),
    linen: chalk.hex(p.bg).bgHex(p.highlight),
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
  caret: '▸',
  bar: '▏',
};
