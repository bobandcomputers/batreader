/**
 * Paste-safe text input. Terminals deliver a paste as ONE multi-character
 * stdin chunk — filtering on input.length === 1 silently rejects it. This
 * helper cleans a chunk for appending: control characters stripped, newlines
 * collapsed to spaces (all app inputs are single-line).
 */

export function printableChunk(input: string): string | null {
  if (!input) return null;
  const cleaned = input
    .replace(/\r\n|\r|\n/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '');
  return cleaned.length ? cleaned : null;
}
