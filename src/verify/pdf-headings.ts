interface PdfTextItem {
  str?: string;
  fontName?: string;
  transform?: number[];
}

interface PdfTextStyle {
  fontFamily?: string;
}

interface TextRun {
  text: string;
  size: number;
  bold: boolean;
}

export interface PdfTextLine {
  text: string;
  y: number;
  start: number;
  end: number;
  size: number;
  bold: boolean;
}

/**
 * Keep the PDF text stream order and line boundaries while retaining enough
 * font information to recognize only visually distinct, standalone headings.
 */
export function pdfTextLines(items: PdfTextItem[], styles: Record<string, PdfTextStyle>): PdfTextLine[] {
  const lines: Array<{ text: string; y: number; runs: TextRun[] }> = [];
  for (const item of items) {
    const text = typeof item.str === 'string' ? item.str : '';
    const transform = item.transform;
    const y = Number(transform?.[5]);
    if (!text || !Number.isFinite(y)) continue;
    let line = lines.at(-1);
    if (!line || line.y !== y) {
      line = { text: '', y, runs: [] };
      lines.push(line);
    }
    const horizontalSize = Math.hypot(Number(transform?.[0]) || 0, Number(transform?.[1]) || 0);
    const verticalSize = Math.hypot(Number(transform?.[2]) || 0, Number(transform?.[3]) || 0);
    const size = horizontalSize || verticalSize;
    const fontName = `${item.fontName ?? ''} ${styles[item.fontName ?? '']?.fontFamily ?? ''}`;
    line.text += text;
    line.runs.push({ text, size, bold: /(?:bold|black|heavy|demi|semibold|semi[- ]?bold)/i.test(fontName) });
  }

  let offset = 0;
  return lines.map((line, index) => {
    const visibleChars = (text: string) => Math.max(1, [...text].filter(char => !/\s/u.test(char)).length);
    const weights = line.runs.map(run => ({ size: run.size, weight: visibleChars(run.text) })).filter(run => run.size > 0);
    const totalWeight = weights.reduce((sum, run) => sum + run.weight, 0);
    let passed = 0;
    const size = weights.sort((a, b) => a.size - b.size).find(run => {
      passed += run.weight;
      return passed >= totalWeight / 2;
    })?.size ?? 0;
    const chars = line.runs.reduce((sum, run) => sum + visibleChars(run.text), 0);
    const boldChars = line.runs.reduce((sum, run) => sum + (run.bold ? visibleChars(run.text) : 0), 0);
    const result = { text: line.text, y: line.y, start: offset, end: offset + line.text.length, size, bold: boldChars / Math.max(1, chars) >= 0.75 };
    offset = result.end + (index + 1 < lines.length ? 1 : 0);
    return result;
  });
}

/** Return text offsets for high-confidence PDF heading lines. */
export function detectPdfHeadingSpans(lines: PdfTextLine[], repeatedLines: ReadonlySet<string> = new Set()): Array<{ start: number; end: number }> {
  if (lines.length < 2) return [];
  const sizeWeights = new Map<number, number>();
  for (const line of lines) {
    if (!line.size) continue;
    const size = Math.round(line.size * 2) / 2;
    sizeWeights.set(size, (sizeWeights.get(size) ?? 0) + Math.max(1, [...line.text].filter(char => !/\s/u.test(char)).length));
  }
  const baseSize = [...sizeWeights].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  const gaps = lines.slice(1).map((line, index) => Math.abs(line.y - lines[index]!.y)).filter(gap => gap > 0);
  const typicalGap = commonGap(gaps);
  const spans: Array<{ start: number; end: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const text = line.text.trim();
    const letters = [...text].filter(char => /\p{L}/u.test(char));
    if (text.length < 3 || text.length > 140 || letters.length < 3 || /\.indd\b/i.test(text)) continue;
    if (/^(?:figure|fig\.?|table|source|note)\s+\d/i.test(text)) continue;
    if (repeatedLines.has(text.toLocaleLowerCase())) continue;
    if (/^\d+(?:\.\d+)*\s*[•·]\s+.+\s+\d{1,4}$/u.test(text)) continue;
    if (/^(?:chapter|part|section|unit|appendix)\b/i.test(text) && /\s\d{1,4}$/u.test(text)) continue;

    // A clear size step is the strongest signal in untagged PDFs. Base size is
    // the character-weighted modal size, so a few titles cannot move it.
    const namedHeading = /^(?:chapter|part|section|unit|appendix)\b/i.test(text);
    const numberedHeading = /^(?:\d+(?:\.\d+)*|[IVXLCDM]{2,})[.):\s]/i.test(text);
    const larger = baseSize > 0 && line.size >= baseSize * 1.18;
    const gapBefore = i > 0 ? Math.abs(line.y - lines[i - 1]!.y) : 0;
    const gapAfter = i + 1 < lines.length ? Math.abs(lines[i + 1]!.y - line.y) : 0;
    // A heading usually has extra room above it. The following baseline can
    // return to the normal body line step, especially in textbook PDFs.
    const spaced = Boolean(typicalGap) && gapBefore >= typicalGap * 1.3 && gapAfter >= typicalGap * 0.9;
    // A page's first/last line is commonly a running head, footer, caption, or
    // body text near a figure. Require an explicit heading shape at those edges.
    if (larger && spaced && (i > 0 && i < lines.length - 1 || namedHeading)) {
      spans.push({ start: line.start, end: line.end });
      continue;
    }
    if (larger && spaced && numberedHeading && i > 0 && i < lines.length - 1) {
      spans.push({ start: line.start, end: line.end });
      continue;
    }

    // Same-size headings need both typographic emphasis and whitespace around
    // the line. This leaves short body lines alone when the source omits font
    // weight metadata or uses regular text.
    if (!line.bold || !typicalGap || i === 0 || i === lines.length - 1) continue;
    if (!spaced) continue;
    spans.push({ start: line.start, end: line.end });
  }
  return spans;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function commonGap(values: number[]): number {
  if (!values.length) return 0;
  const counts = new Map<number, number>();
  for (const value of values) {
    const rounded = Math.round(value);
    counts.set(rounded, (counts.get(rounded) ?? 0) + 1);
  }
  const mode = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
  return mode ?? median(values);
}
