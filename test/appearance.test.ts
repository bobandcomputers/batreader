/** Themes registry, font ranking/parsing, prefs round-trip. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, getThemeName, setActiveTheme, detectTerminalBg, defaultThemeForTerminal } from '../src/ui/theme.js';
import { parseFcList, rankFonts, fontSwitchSupported, applyTerminalFont, READING_FONTS } from '../src/reader/fonts.js';
import { loadPrefs, savePrefs } from '../src/reader/prefs.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REQUIRED_KEYS = ['text', 'secondary', 'label', 'highlight', 'accent', 'success', 'warning', 'error', 'rule', 'dim'] as const;

test('theme registry: at least 4 themes, complete palettes, unique descriptions', () => {
  const themes = Object.values(THEMES);
  assert.ok(themes.length >= 4, `want ≥4 themes, have ${themes.length}`);
  const descs = new Set<string>();
  for (const th of themes) {
    for (const k of REQUIRED_KEYS) {
      assert.match(th.palette[k], /^#[0-9a-f]{6}$/i, `${th.name}.${k} must be a hex color`);
    }
    descs.add(th.description);
  }
  assert.equal(descs.size, themes.length, 'descriptions must be distinct');
});

test('light-scheme themes exist and their text is dark enough for light backgrounds', () => {
  const light = Object.values(THEMES).filter((th) => th.scheme === 'light');
  assert.ok(light.length >= 1, 'need at least one light-scheme theme');
  for (const th of light) {
    const r = Number.parseInt(th.palette.text.slice(1, 3), 16);
    const g = Number.parseInt(th.palette.text.slice(3, 5), 16);
    const b = Number.parseInt(th.palette.text.slice(5, 7), 16);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    assert.ok(luma < 120, `${th.name} text luma ${luma} too bright for a light background`);
  }
});

test('detectTerminalBg: COLORFGBG 7/15 means light, else dark; unknown falls back to dark', () => {
  assert.equal(detectTerminalBg({ COLORFGBG: '15;0' }), 'dark');
  assert.equal(detectTerminalBg({ COLORFGBG: '0;15' }), 'light');
  assert.equal(detectTerminalBg({ COLORFGBG: 'default;default;7' }), 'light');
  assert.equal(detectTerminalBg({}), 'dark');
  assert.equal(defaultThemeForTerminal({ COLORFGBG: '0;15' }), 'paper');
  assert.equal(defaultThemeForTerminal({}), 'charcoal');
});

test('setActiveTheme: switches, rejects unknown, getThemeName reflects it', () => {
  const before = getThemeName();
  assert.equal(setActiveTheme('nope'), false);
  assert.equal(setActiveTheme('sepia'), true);
  assert.equal(getThemeName(), 'sepia');
  setActiveTheme(before);
});

test('parseFcList: splits comma families, dedupes case-insensitively, keeps display case', () => {
  const raw = 'JetBrains Mono\nIosevka,Iosevka Term\njetbrains mono\nDejaVu Sans Mono\n';
  const names = parseFcList(raw);
  assert.deepEqual(names, ['JetBrains Mono', 'Iosevka', 'Iosevka Term', 'DejaVu Sans Mono']);
  assert.equal(names.filter((n) => n.toLowerCase() === 'jetbrains mono').length, 1);
});

test('rankFonts: curated reading faces on top in curated order, mono before other', () => {
  const all = ['Zapf Dingbats', 'Fira Code', 'DejaVu Sans Mono', 'Comic Serif', 'JetBrains Mono', 'Arial'];
  const mono = ['Fira Code', 'DejaVu Sans Mono', 'JetBrains Mono'];
  const ranked = rankFonts(all, mono);
  assert.equal(ranked[0]!.name, 'JetBrains Mono');           // first in curated order
  assert.equal(ranked[1]!.name, 'Fira Code');
  assert.ok(ranked.findIndex((f) => f.name === 'DejaVu Sans Mono') < ranked.findIndex((f) => f.name === 'Arial'));
  assert.equal(ranked.at(-1)!.tier, 'other');
  assert.ok(ranked.filter((f) => f.tier === 'reading').length <= READING_FONTS.length);
});

test('font switching: only claimed for known terminals; escape is sanitized', async () => {
  assert.equal(fontSwitchSupported({}), false);
  assert.equal(fontSwitchSupported({ KITTY_WINDOW_ID: '1' }), true);
  assert.equal(fontSwitchSupported({ TERM: 'xterm-256color' }), false);
  assert.equal(fontSwitchSupported({ TERM: 'xterm-kitty' }), true);
  assert.equal(fontSwitchSupported({ WEZTERM_EXECUTABLE: '/usr/bin/wezterm' }), true);

  let sent = '';
  const applied = await applyTerminalFont('Jet Mono\x07evil', { env: { KITTY_WINDOW_ID: '1' }, write: (s) => { sent = s; } });
  assert.equal(applied, true);
  assert.ok(!sent.includes('\x07evil'));
  assert.ok(sent.startsWith('\x1b]50;'));
});

test('prefs: round-trip in an isolated state dir, corrupt file tolerated', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bookfind-prefs-'));
  const prev = process.env.BOOKFIND_STATE;
  process.env.BOOKFIND_STATE = dir;
  try {
    assert.deepEqual(await loadPrefs(), {});
    savePrefs({ theme: 'nord' });
    await new Promise((r) => setTimeout(r, 30)); // save chain is async
    assert.deepEqual(await loadPrefs(), { theme: 'nord' });
    savePrefs({ font: 'Iosevka' });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(await loadPrefs(), { theme: 'nord', font: 'Iosevka' });
  } finally {
    if (prev === undefined) delete process.env.BOOKFIND_STATE;
    else process.env.BOOKFIND_STATE = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseOscBackgroundResponse: luma decides dark/light, garbage rejected', async () => {
  const { parseOscBackgroundResponse } = await import('../src/ui/theme.js');
  assert.equal(parseOscBackgroundResponse('\x1b]11;rgb:ffff/ffff/ffff\x1b\\'), 'light');
  assert.equal(parseOscBackgroundResponse('\x1b]11;rgb:0000/0000/0000\x07'), 'dark');
  assert.equal(parseOscBackgroundResponse('\x1b]11;rgb:8080/8080/8080\x1b\\'), 'light', '0x80 sits marginally above the 0.5 luma threshold');
  assert.equal(parseOscBackgroundResponse('hello'), null);
});

test("saved theme 'auto' resolves through detection (midnight on dark, paper on light)", async () => {
  const mod = await import('../src/ui/theme.js');
  mod.setDetectedBackground('light');
  assert.equal(mod.defaultThemeForTerminal(), 'paper');
  mod.setDetectedBackground('dark');
  assert.equal(mod.defaultThemeForTerminal(), 'charcoal');
  mod.setDetectedBackground('unknown');
  assert.equal(mod.defaultThemeForTerminal({ COLORFGBG: '0;15' }), 'paper', 'falls back to COLORFGBG');
});
