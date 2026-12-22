/**
 * Pure word model over laid-out reader lines: word geometry for the selection
 * cursor, and sentence extraction for contextual analysis.
 */

export interface LineWord { wordIdx: number; start: number; end: number; text: string }

/** Words of one laid-out line with their character spans (display form kept). */
export function wordsOfLine(line: string): LineWord[] {
  if (line.startsWith('\u0001batreader-image:')) return [];
  const out: LineWord[] = [];
  const re = /\S+/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    out.push({ wordIdx: out.length, start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  return out;
}

/** The laid-out lines belong to paragraphs separated by blank lines. */
export function paragraphOf(lines: string[], lineIdx: number): { text: string; startLine: number; wordsBefore: number } {
  const imageLine = (line: string | undefined): boolean => line?.startsWith('\u0001batreader-image:') ?? false;
  let start = lineIdx;
  while (start > 0 && lines[start - 1]!.trim() !== '' && !imageLine(lines[start - 1])) start--;
  let end = lineIdx;
  while (end < lines.length - 1 && lines[end + 1]!.trim() !== '' && !imageLine(lines[end + 1])) end++;
  const slice = lines.slice(start, end + 1).filter(line => !imageLine(line));
  let wordsBefore = 0;
  for (let i = 0; i < lineIdx - start; i++) wordsBefore += wordsOfLine(slice[i]!).length;
  return { text: slice.join(' ').replace(/\s+/g, ' ').trim(), startLine: start, wordsBefore };
}

/** Split a paragraph into sentences (abbreviation-naive but safe for prose). */
export function sentencesOf(paragraph: string): string[] {
  const parts = paragraph.match(/[^.!?]+[.!?]+["'”’)]?|[^.!?]+$/g) ?? [paragraph];
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** How many times the word appears among the first `tokenCountBefore` tokens — the word cursor's occurrence number. */
export function nthOccurrenceBefore(paragraph: string, tokenCountBefore: number, word: string): number {
  const norm = (x: string): string => x.toLowerCase().replace(/[^\p{L}\p{N}'’-]+/gu, ' ').trim();
  const target = norm(word);
  let seen = 0;
  const tokens = paragraph.split(/\s+/).slice(0, Math.max(0, tokenCountBefore));
  for (const tok of tokens) if (norm(tok) === target) seen++;
  return seen;
}

/**
 * Sentence containing the Nth occurrence of a word (case/punctuation-normalized
 * comparison) inside its paragraph. N is the count of earlier occurrences of
 * the same word, so repeated words resolve to the right sentence.
 */
export function sentenceForOccurrence(paragraph: string, nth: number, word: string): string | undefined {
  const sentences = sentencesOf(paragraph);
  const norm = (x: string): string => x.toLowerCase().replace(/[^\p{L}\p{N}'’-]+/gu, ' ').trim();
  const target = norm(word);
  let seen = 0;
  for (const sentence of sentences) {
    for (const tok of sentence.split(/\s+/)) {
      if (norm(tok) === target) {
        if (seen === nth) return sentence;
        seen++;
      }
    }
  }
  return sentences[0] ?? paragraph.slice(0, 200);
}

export { paragraphOf as paragraphAround };
