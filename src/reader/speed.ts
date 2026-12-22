/**
 * Fast-reading tokenization (RSVP). Pure: laid-out lines → timed word tokens.
 * ORP = optimal recognition point, the letter the eye should fixate on.
 */

import { isImageLayoutLine } from './layout.js';

export interface RsvpToken {
  word: string;
  orp: number;      // index of the fixation letter
  pause: number;    // display-duration multiplier for this word
  lineIdx: number;  // source line in the laid-out section (for progress sync)
}

/** Standard RSVP fixation heuristic. */
export function orpIndex(word: string): number {
  const n = word.length;
  if (n <= 1) return 0;
  if (n <= 5) return 1;
  if (n <= 9) return 2;
  if (n <= 13) return 3;
  return 4;
}

/** Longer displays for clause/sentence ends and long words — the eye needs the extra beat. */
export function pauseMultiplier(word: string): number {
  let m = 1;
  if (word.length > 8) m = Math.max(m, 1.3);
  if (/[.!?…]["')\]]?$/.test(word)) m = Math.max(m, 2.4);
  else if (/[,;:—–]["')\]]?$/.test(word)) m = Math.max(m, 1.6);
  return m;
}

/**
 * Flatten laid-out section lines into RSVP tokens starting at `fromLine`.
 * Heading markers ('## ') are stripped; blank lines only extend the previous
 * word's pause (paragraph break), emitting no tokens of their own.
 */
export function tokenizeLines(lines: string[], fromLine = 0): RsvpToken[] {
  const out: RsvpToken[] = [];
  for (let i = Math.max(0, fromLine); i < lines.length; i++) {
    const line = lines[i]!;
    if (isImageLayoutLine(line)) continue;
    if (!line.trim()) {
      if (out.length) out[out.length - 1] = { ...out[out.length - 1]!, pause: Math.max(out[out.length - 1]!.pause, 3.0) };
      continue;
    }
    const text = line.startsWith('## ') ? line.slice(3) : line;
    for (const word of text.split(/\s+/).filter(Boolean)) {
      out.push({ word, orp: orpIndex(word), pause: pauseMultiplier(word), lineIdx: i });
    }
  }
  return out;
}

/**
 * Step back a section: walk upward from `fromSec` to the nearest section that
 * yields tokens (layouts are section-local by design, so no full-book
 * pre-layout), returning that section's tokens from the start.
 */
export function previousTokens<S>(
  sections: S[],
  width: number,
  fromSec: number,
  layout: (section: S, width: number) => string[],
): { secIdx: number; tokens: RsvpToken[] } | null {
  for (let s = Math.min(fromSec, sections.length - 1) - 1; s >= 0; s--) {
    const tokens = tokenizeLines(layout(sections[s]!, width), 0);
    if (tokens.length) return { secIdx: s, tokens };
  }
  return null;
}
