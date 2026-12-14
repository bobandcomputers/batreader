/**
 * Chapter detection for plain text (Gutenberg-style): a chapter heading is a
 * short single-line paragraph matching a known heading shape — "CHAPTER I",
 * "Chapter 1", "فصل اول", a bare roman numeral, "1. A Title", "PART TWO",
 * or a standalone marker word (Prologue, Introduction…). With enough hits the
 * text splits at them and the sidebar gets real chapters; otherwise the
 * 8-paragraph implicit chunks stay (a false chapter list is worse than none).
 */

export interface TxtHeading { title: string; paraIdx: number }

const NUMBER_WORD = '(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))';
const FA_NUMBER = '(?:اول|یکم|دوم|سوم|چهارم|پنجم|ششم|هفتم|هشتم|نهم|دهم|یازدهم|دوازدهم)';
const HEADING_RES: RegExp[] = [
  new RegExp(`^chapter\\s+((?:the\\s+)?${NUMBER_WORD}|[ivxlcdm]{1,8}\\b\\.?|\\d{1,3}\\b\\.?)$`, 'i'),
  /^(prologue|epilogue|introduction|preface|foreword|afterword|conclusion|epigraph|appendix[ivx]?)\.?$/i,
  /^(part|book)\s+((?:one|two|three|four|five|six)|[ivxlcdm]{1,7}\b\.?|\d{1,2}\b\.?)$/i,
  /^[IVXLCDM]{2,8}\.?$/, // bare roman numeral heading ("XLVII"), uppercase only
  /^[IVXLCDM]\.$/,
  /^\d{1,3}[.):]\s+(\p{Lu}|["'“«]|[\u0600-\u06FF]).{0,48}$/u, // "1. A Title"
  new RegExp(`^فصل[\\s\\u200c]+(${FA_NUMBER}|[\\u06F0-\\u06F9]{1,3}|[0-9]{1,3})(\\s*[:：]\\s*\\S.{0,40})?$`), // فصل اول / فصل ۳ / فصل دوم: عنوان
];

/** A heading paragraph: single short line matching a known chapter shape. */
export function isChapterHeading(para: string): boolean {
  if (para.includes('\n')) return false;
  const line = para.replace(/\s+/g, ' ').trim();
  if (!line || line.length > 80) return false;
  return HEADING_RES.some((re) => re.test(line));
}

/** Heading paragraphs in order; a heading right after a heading is a subtitle, not a chapter. */
export function detectTxtChapters(paras: string[]): TxtHeading[] {
  const hits: TxtHeading[] = [];
  let prev = -2;
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!;
    if (!isChapterHeading(p)) continue;
    if (i === prev + 1) { prev = i; continue; }
    hits.push({ title: p.replace(/\s+/g, ' ').trim().replace(/\s*[.:]$/, ''), paraIdx: i });
    prev = i;
  }
  return hits;
}

export const TXT_CHAPTER_MIN_HEADINGS = 2;
export const TXT_CHAPTER_MAX_HEADINGS = 250;
export const TXT_CHAPTER_MIN_CHARS = 3000;

/**
 * Split a plain-text book into sections: chapters at detected headings (with
 * any front matter kept as its own section), falling back to 8-paragraph
 * implicit chunks when detection does not clear the sanity thresholds.
 */
export function txtSections(
  text: string,
  bookId: string,
  makeId: (idx: number, hint?: string) => string,
): { sections: Array<{ stableId: string; kind: 'chapter' | 'implicit'; title?: string; blocks: string[] }>; toc: { title: string; sectionIdx: number }[] } {
  const paras = text.split(/\n\s*\n+/).map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  if (paras.length === 0) return { sections: [{ stableId: makeId(0), kind: 'implicit', blocks: [] }], toc: [] };
  const headings = detectTxtChapters(paras);
  if (headings.length < TXT_CHAPTER_MIN_HEADINGS || headings.length > TXT_CHAPTER_MAX_HEADINGS || text.length < TXT_CHAPTER_MIN_CHARS) {
    const sections: Array<{ stableId: string; kind: 'implicit'; blocks: string[] }> = [];
    for (let i = 0; i < paras.length; i += 8) sections.push({ stableId: makeId(sections.length), kind: 'implicit', blocks: paras.slice(i, i + 8) });
    return { sections, toc: [] };
  }
  const sections: Array<{ stableId: string; kind: 'chapter' | 'implicit'; title?: string; blocks: string[] }> = [];
  const toc: { title: string; sectionIdx: number }[] = [];
  const first = headings[0]!.paraIdx;
  if (first > 0) sections.push({ stableId: makeId(0, 'front'), kind: 'implicit', title: 'Front matter', blocks: paras.slice(0, first) });
  for (let h = 0; h < headings.length; h++) {
    const start = headings[h]!.paraIdx;
    const end = h + 1 < headings.length ? headings[h + 1]!.paraIdx : paras.length;
    const title = headings[h]!.title;
    const secIdx = sections.length;
    sections.push({ stableId: makeId(secIdx, title.slice(0, 30)), kind: 'chapter', title, blocks: paras.slice(start + 1, end) });
    toc.push({ title, sectionIdx: secIdx });
  }
  return { sections, toc };
}
