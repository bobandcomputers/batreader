/**
 * ThemePicker — the library's theme chooser. Same contract as the reader's:
 * the theme under the cursor applies live (so the whole screen repaints in
 * the candidate theme), ⏎ saves it for every run, Esc reverts to the theme
 * the picker was opened with.
 */

import React, { useRef, useState } from 'react';
import { useInput } from 'ink';
import { THEMES, getThemeName, setActiveTheme, themeNamesGrouped, t } from './theme.js';
import { savePrefs } from '../reader/prefs.js';
import { LibraryWindow, windowSize } from './library-window.js';
import { truncVisual as fit } from '../util/text.js';
import { hints } from './shelf.js';

export interface ThemePickerProps {
  /** The candidate theme under the cursor was applied — repaint the screen. */
  onChanged: () => void;
  /** Picker closed; `applied` says whether ⏎ committed a theme. */
  onDone: (applied: boolean) => void;
  cols: number;
  bg: string[];
}

export function ThemePicker({ onDone, onChanged, cols, bg }: ThemePickerProps): React.ReactElement {
  const names = themeNamesGrouped().ordered;
  const [idx, setIdx] = useState(() => Math.max(0, names.indexOf(getThemeName())));
  // the theme the picker opened with — Esc restores it
  const base = useRef(getThemeName());

  useInput((input, key) => {
    const max = Math.max(0, names.length - 1);
    const move = (delta: number): void => {
      const next = Math.max(0, Math.min(max, idx + delta));
      if (next === idx) return;
      setIdx(next);
      setActiveTheme(names[next]!); // preview under the cursor, live
      onChanged();
    };
    if (key.escape || input === 'q') {
      if (getThemeName() !== base.current) {
        setActiveTheme(base.current);
        onChanged();
      }
      onDone(false);
      return;
    }
    if (key.upArrow || (input === 'k' && !key.upArrow && !key.downArrow)) { move(-1); return; }
    if (key.downArrow || (input === 'j' && !key.upArrow && !key.downArrow)) { move(1); return; }
    if (key.pageUp) { move(-names.length); return; }
    if (key.pageDown) { move(names.length); return; }
    if (key.return && names.length > 0) {
      const name = names[idx]!;
      setActiveTheme(name);
      savePrefs({ theme: name });
      onDone(true);
    }
  });

  const { width, inner, capacity } = windowSize(cols, bg.length, 58);
  const start = Math.max(0, Math.min(idx - Math.min(2, capacity - 1), names.length - capacity));
  const lines = names.slice(start, start + capacity).map((name, i) => {
    const active = start + i === idx;
    const theme = THEMES[name];
    const text = `${active ? '▸ ' : '  '}${name.padEnd(11)}${inner >= 35 ? theme.description : theme.scheme}`;
    return (active ? t.now : t.text)(fit(text, inner));
  });
  return <LibraryWindow bg={bg} cols={cols} width={width} title="Theme" lines={lines}
    footer={hints(inner, [['Enter', 'Save'], ['Esc', 'Revert'], ['↑↓', 'Preview']])} />;
}
