/**
 * Spinner — animated waiting indicator, braille frames, theme-colored.
 * Self-animating on an interval; keep it cheap and restrained per the design language.
 */

import React, { useEffect, useState } from 'react';
import { Text } from 'ink';
import { t } from './theme.js';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function Spinner({ label }: { label?: string }): React.ReactElement {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), 80);
    return () => clearInterval(iv);
  }, []);
  return (
    <Text>
      {t.accent(FRAMES[frame])}
      {label ? t.secondary(` ${label}`) : ''}
    </Text>
  );
}

/** Animated trailing dots for status lines that already have content. */
export function WorkingDots({ prefix }: { prefix: string }): React.ReactElement {
  const [n, setN] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setN((x) => (x + 1) % 4), 350);
    return () => clearInterval(iv);
  }, []);
  return <Text>{t.secondary(prefix)}{t.dim('.'.repeat(n))}{t.dim(' '.repeat(3 - n))}</Text>;
}
