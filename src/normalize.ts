/**
 * Stage 0 — deterministic normalization and query parsing.
 * Pure functions; never invents metadata. `unknown` beats a wrong guess.
 */

export interface BookQuery {
  raw: string;
  title?: string;
  authors?: string[];
  isbn?: string;
  language?: string;
  intent: 'title_author' | 'title_only' | 'author_only' | 'isbn' | 'topic';
}

export type EditionKind =
  | 'original' | 'other_edition' | 'translation' | 'abridged'
  | 'summary' | 'adaptation' | 'anthology' | 'volume' | 'unknown';

export const EDITION_MARKERS: Array<{ re: RegExp; kind: EditionKind; flag?: string }> = [
  { re: /\bsumm?ar(y|ies)\b|\bstudy guide\b|sparknotes|cliffs?notes|\bbook summary\b/i, kind: 'summary', flag: 'summary' },
  { re: /\babridg(e|ed|ement)\b/i, kind: 'abridged' },
  { re: /\bunabridged\b|\bcomplete\b|\bfull and complete\b/i, kind: 'other_edition' },
  { re: /\bannotated\b|\billustrated\b|\bintroduction by\b/i, kind: 'other_edition' },
  { re: /\bvol(ume|\.)\s*(\d+|[ivx]+)\b|\bpart\s*(\d+|[ivx]+)\b|\bbook\s+(\d+|[ivx]+)\b/i, kind: 'volume' },
  { re: /\bcollected works\b|\bcomplete works\b|\bantholog(y|ies)\b/i, kind: 'anthology' },
  { re: /\bmovie tie.?in\b|\bfilm tie.?in\b|\bscreenplay\b|\bdramatized\b|\bradio dram/i, kind: 'adaptation' },
  { re: /\btranslat(ed|ion) (by|from|into)\b|\btransl\.\b/i, kind: 'translation' },
];

const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };

export function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** NFKC fold: punctuation→space, &→and, casefold, collapse innerspace. Keeps digits. */
export function foldTitle(s: string): string {
  return normalizeWhitespace(
    s.normalize('NFKC')
      .replace(/&/g, ' and ')
      .replace(/[''´`]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .toLowerCase()
  );
}

export function splitSubtitle(raw: string): { title: string; subtitle?: string } {
  const t = normalizeWhitespace(raw);
  const m = t.match(/^(.{3,120}?)\s*[:—–]\s*(.+)$/u);
  if (m && m[1].length > 2) return { title: m[1], subtitle: m[2] };
  return { title: t };
}

export function detectEdition(text: string): { kind: EditionKind; flags: string[] } {
  const flags: string[] = [];
  let kind: EditionKind = 'unknown';
  for (const m of EDITION_MARKERS) {
    if (m.re.test(text)) {
      flags.push(m.flag ?? m.kind);
      if (kind === 'unknown' || (m.kind !== 'other_edition' && kind === 'other_edition')) kind = m.kind;
    }
  }
  return { kind, flags };
}

export function romanFold(s: string): string {
  return s.replace(/\b(x{0,3}(?:ix|iv|v?i{1,3}))(?![a-z])\b/gi, (m) => {
    const n = ROMAN[m.toLowerCase()];
    return n !== undefined && n <= 10 ? String(n) : m;
  });
}

/** ISBN-10/13 detector with checksum validation. Returns normalized ISBN-13. */
export function tryIsbn(raw: string): string | undefined {
  const digits = raw.replace(/[-\s]/g, '');
  if (/^\d{9}[\dXx]$/.test(digits)) return isbn10to13(digits);
  if (/^\d{13}$/.test(digits) && isbn13Check(digits)) return digits;
  return undefined;
}
function isbn13Check(d: string): boolean {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}
function isbn10to13(d: string): string | undefined {
  // validate ISBN-10 checksum (mod 11) before conversion — invalid sources stay rejected
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const c = d[i];
    const digit = (i === 9 ? c.toUpperCase() : c) === 'X' ? 10 : Number(c);
    if (!Number.isFinite(digit)) return undefined;
    sum += digit * (10 - i);
  }
  if (sum % 11 !== 0) return undefined;
  const body = '978' + d.slice(0, 9);
  let sum13 = 0;
  for (let i = 0; i < 12; i++) sum13 += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  const check = (10 - (sum13 % 10)) % 10;
  return body + check;
}

const LANG_TOKENS: Record<string, string> = {
  russian: 'ru', russian_language: 'ru', german: 'de', french: 'fr', spanish: 'es',
  italian: 'it', portuguese: 'pt', japanese: 'ja', chinese: 'zh', english: 'en',
};

/** Parse "Hobbit by Tolkien", "title, author", bare ISBN, "War and Peace in russian". */
export function parseQuery(raw: string): BookQuery {
  const q0 = normalizeWhitespace(raw);
  const isbn = tryIsbn(q0);
  if (isbn) return { raw: q0, isbn, intent: 'isbn' };

  let language: string | undefined;
  let body = q0;
  const langM = body.match(/\bin\s+(english|german|french|spanish|russian|italian|portuguese|japanese|chinese)\s*(?:language)?$/i);
  if (langM) {
    language = LANG_TOKENS[langM[1].toLowerCase()];
    body = normalizeWhitespace(body.slice(0, langM.index));
  }

  const byRe = /\s+by\s+/i;
  const commaIdx = body.includes(',') ? body.indexOf(',') : -1;
  const byIdx = (() => {
    const m = body.match(byRe);
    return m && m.index !== undefined ? m.index : -1;
  })();

  if (byIdx > 2 && body.length - byIdx > 3) {
    return { raw: q0, title: body.slice(0, byIdx), authors: [body.slice(byIdx + 4)], language, isbn: undefined, intent: 'title_author' };
  }
  if (commaIdx > 2 && commaIdx < body.length - 3) {
    return { raw: q0, title: body.slice(0, commaIdx), authors: [normalizeWhitespace(body.slice(commaIdx + 1))], language, isbn: undefined, intent: 'title_author' };
  }

  const words = body.split(/\s+/);
  if (words.length <= 3 && /^(dr|mr|mrs|ms|prof|st)\.?$/i.test(words.at(-1) ?? '') === false && looksLikePerson(words.join(' '))) {
    return { raw: q0, authors: [body], language, isbn: undefined, intent: 'author_only' };
  }
  return { raw: q0, title: body || undefined, language, isbn: undefined, intent: body.trim().length ? 'title_only' : 'topic' };
}

const NAME_HINTS = /(?:(?:jr|sr|st)\.?$)|((?:^|\s)[A-Z]\.){1,3}$|^(van|von|de|del|della|da|bin|al)\b/i;

function looksLikePerson(s: string): boolean {
  const caps = s.split(/\s+/).filter((w) => /^[A-Z][a-z'’-]*$/.test(w) || /^[A-Z]\.?$/.test(w));
  return caps.length >= 2 || NAME_HINTS.test(s);
}
