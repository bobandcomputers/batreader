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
  /** Themes sharing a family keep their colors while changing light/dark scheme. */
  family?: string;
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
  cherry: {
    name: 'cherry',
    description: 'soft cherry blossom · berry accents',
    scheme: 'light',
    palette: {
      bg: '#fff1f2',
      text: '#3b1018', secondary: '#5b2630', label: '#8f1d35', highlight: '#124e78', accent: '#12645a',
      success: '#246b35', warning: '#6b4e00', error: '#a3162f', rule: '#82757a', dim: '#625962',
    },
  },
  banana: {
    name: 'banana',
    description: 'sunny banana cream · leafy accents',
    scheme: 'light',
    palette: {
      bg: '#fff9db',
      text: '#3b2f00', secondary: '#5f5009', label: '#7a2e00', highlight: '#154c75', accent: '#16634b',
      success: '#276233', warning: '#6b4e00', error: '#9f2a1b', rule: '#80734c', dim: '#635c43',
    },
  },
  strawberries: {
    name: 'strawberries',
    description: 'strawberry milk · fresh green accents',
    scheme: 'light',
    palette: {
      bg: '#fff0f3',
      text: '#35141b', secondary: '#5b2a34', label: '#9a2340', highlight: '#124e78', accent: '#176346',
      success: '#246b35', warning: '#6b4e00', error: '#a3162f', rule: '#82757a', dim: '#625962',
    },
  },
  monkey: {
    name: 'monkey',
    description: 'warm jungle earth · canopy accents',
    scheme: 'light',
    palette: {
      bg: '#f5efe5',
      text: '#2e241a', secondary: '#5e4d3d', label: '#783b2d', highlight: '#124f74', accent: '#276044',
      success: '#3f682e', warning: '#765200', error: '#983c2d', rule: '#7c7164', dim: '#61584d',
    },
  },
  'charcoal-light': {
    name: 'charcoal · light',
    family: 'charcoal',
    description: 'soft silver paper · dusty rose + steel blue',
    scheme: 'light',
    palette: {
      bg: '#f1f2f4',
      text: '#25282c', secondary: '#4d5966', label: '#7b4141', highlight: '#315f7e', accent: '#2d655d',
      success: '#386339', warning: '#654d12', error: '#873c33', rule: '#777b80', dim: '#555b62',
    },
  },
  'sepia-light': {
    name: 'sepia · light',
    family: 'sepia',
    description: 'candlelit parchment · amber and walnut ink',
    scheme: 'light',
    palette: {
      bg: '#f4ecd9',
      text: '#302718', secondary: '#584b33', label: '#79430f', highlight: '#475f75', accent: '#405e50',
      success: '#456136', warning: '#654900', error: '#873b2b', rule: '#777062', dim: '#514732',
    },
  },
  'nord-light': {
    name: 'nord · light',
    family: 'nord',
    description: 'pale arctic blue-gray · frost accents',
    scheme: 'light',
    palette: {
      bg: '#eceff4',
      text: '#2e3440', secondary: '#4d5668', label: '#744d72', highlight: '#315c76', accent: '#315f5d',
      success: '#435f35', warning: '#66511d', error: '#8c3d47', rule: '#737987', dim: '#555d6b',
    },
  },
  'midnight-light': {
    name: 'midnight · light',
    family: 'midnight',
    description: 'quiet silver paper · low-glare slate ink',
    scheme: 'light',
    palette: {
      bg: '#f4f4f6',
      text: '#22232a', secondary: '#4e505b', label: '#684b4b', highlight: '#38546f', accent: '#315d56',
      success: '#3d643e', warning: '#63531c', error: '#873d35', rule: '#777981', dim: '#565760',
    },
  },
  'solar-light': {
    name: 'solar · light',
    family: 'solar',
    description: 'solarized parchment · classic teal ink',
    scheme: 'light',
    palette: {
      bg: '#fdf6e3',
      text: '#073642', secondary: '#385b62', label: '#8b3c32', highlight: '#285e80', accent: '#286458',
      success: '#496b28', warning: '#705500', error: '#9a3a24', rule: '#728284', dim: '#4e6264',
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
  'paper-dark': {
    name: 'paper · dark',
    family: 'paper',
    description: 'warm parchment tones · low-light ink',
    scheme: 'dark',
    palette: {
      bg: '#24211c',
      text: '#e8dfce', secondary: '#b6a98e', label: '#e4a08e', highlight: '#8db4d1', accent: '#8fc7b6',
      success: '#a7c98a', warning: '#e1c879', error: '#e08d7f', rule: '#797367', dim: '#aaa08d',
    },
  },
  'contrast-dark': {
    name: 'contrast · dark',
    family: 'contrast',
    description: 'maximum-contrast white ink on black',
    scheme: 'dark',
    palette: {
      bg: '#111111',
      text: '#ffffff', secondary: '#d2d2d2', label: '#ff9999', highlight: '#83bdff', accent: '#66e0c2',
      success: '#79e38a', warning: '#ffda70', error: '#ff8989', rule: '#858585', dim: '#b2b2b2',
    },
  },
  'cherry-dark': {
    name: 'cherry · dark',
    family: 'cherry',
    description: 'blossom after dusk · berry accents',
    scheme: 'dark',
    palette: {
      bg: '#26181d',
      text: '#f6dce3', secondary: '#d4a9b4', label: '#ff9bb0', highlight: '#8ed0f5', accent: '#79d8bb',
      success: '#91d391', warning: '#f0cd70', error: '#ff9388', rule: '#817279', dim: '#b59ca4',
    },
  },
  'banana-dark': {
    name: 'banana · dark',
    family: 'banana',
    description: 'ripe banana gold · leafy accents at night',
    scheme: 'dark',
    palette: {
      bg: '#262211',
      text: '#f2e7aa', secondary: '#c9bb78', label: '#ffc078', highlight: '#83c5ef', accent: '#83d0a4',
      success: '#98d58c', warning: '#f0cf6c', error: '#f18e7c', rule: '#80784e', dim: '#b1a777',
    },
  },
  'strawberries-dark': {
    name: 'strawberries · dark',
    family: 'strawberries',
    description: 'berry cream after dusk · fresh green accents',
    scheme: 'dark',
    palette: {
      bg: '#29191e',
      text: '#f7dfe5', secondary: '#d7acb7', label: '#ff9fb2', highlight: '#8ed0f5', accent: '#82d4ae',
      success: '#93d393', warning: '#f0cd70', error: '#ff9388', rule: '#847379', dim: '#b79da5',
    },
  },
  'monkey-dark': {
    name: 'monkey · dark',
    family: 'monkey',
    description: 'warm jungle earth · canopy accents at night',
    scheme: 'dark',
    palette: {
      bg: '#251e18',
      text: '#eadcc7', secondary: '#c3ad91', label: '#e7a98d', highlight: '#8cc4dc', accent: '#8bcca1',
      success: '#a5ca84', warning: '#e4c56c', error: '#e58a78', rule: '#7c7061', dim: '#afa18e',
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

/** Find the light/dark counterpart in a theme's family. */
export function themeVariant(name: string, scheme: Theme['scheme']): string | undefined {
  const current = THEMES[name];
  if (!current) return undefined;
  const family = current.family ?? name;
  return Object.entries(THEMES).find(([key, theme]) =>
    (theme.family ?? key) === family && theme.scheme === scheme,
  )?.[0];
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
    subheading: chalk.hex(p.accent).bold,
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
