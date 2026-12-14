/** Theme legibility gate: every palette role must hold WCAG contrast against
 *  the canonical terminal backgrounds of its scheme (dark vs light). */

import test from 'node:test';
import assert from 'node:assert/strict';

const { THEMES } = await import('../src/ui/theme.js');

function luminance(hex: string): number {
  const c = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}

function contrast(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const DARK_BGS = ['#000000', '#1e1e1e', '#262626'];
const LIGHT_BGS = ['#ffffff', '#faf6ec', '#e8e4d8'];
// body text must be fully readable; accents clearly visible; dim is muted by design
const ROLES: Array<[keyof import('../src/ui/theme.js').Theme['palette'], number]> = [
  ['text', 4.5], ['secondary', 3], ['accent', 3], ['highlight', 3],
  ['label', 3], ['warning', 3], ['error', 3], ['success', 3], ['dim', 2.0],
];

test('theme palettes hold WCAG contrast on their OWN painted background', () => {
  const failures: string[] = [];
  for (const [name, theme] of Object.entries(THEMES)) {
    const bg = theme.palette.bg;
    for (const role of Object.keys(theme.palette) as Array<keyof typeof theme.palette>) {
      if (role === 'bg') continue;
      const min = role === 'rule' ? 3 : 4.5;
      const c = contrast(theme.palette[role], bg);
      if (c < min) failures.push(`${name}.${role} on its own bg ${bg} = ${c.toFixed(2)} (< ${min})`);
    }
  }
  assert.deepEqual(failures, [], `contrast failures against own bg:\n${failures.join('\n')}`);
});

test('theme palettes hold WCAG contrast on their scheme backgrounds', () => {
  const failures: string[] = [];
  for (const [name, theme] of Object.entries(THEMES)) {
    const bgs = theme.scheme === 'dark' ? DARK_BGS : LIGHT_BGS;
    for (const bg of bgs) {
      for (const [role, min] of ROLES) {
        const c = contrast(theme.palette[role], bg);
        if (c < min) failures.push(`${name}.${role} on ${bg} = ${c.toFixed(2)} (< ${min})`);
      }
    }
  }
  assert.equal(failures.length, 0, `\n${failures.join('\n')}`);
});
