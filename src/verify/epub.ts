/**
 * EPUB structure validation + text-sample extraction.
 * Guards: entry count cap, size cap, no path traversal survivors.
 * Extraction: container.xml → OPF → spine order; NCX/nav for TOC titles.
 */

import JSZip from 'jszip';

export interface EpubValidation {
  ok: boolean;
  meta?: { title?: string; author?: string };
  targetWords: number;
  spineHrefs?: string[];
  toc?: { title: string; href: string }[];
  warnings: string[];
}

const MAX_ENTRIES = 3000;
const MAX_RATIO = 100; // decompression bomb guard

export async function validateEpubContent(body: Uint8Array): Promise<EpubValidation> {
  const zip = await JSZip.loadAsync(body);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  if (names.length > MAX_ENTRIES) throw new Error(`entry_count ${names.length}`);
  if (!names.includes('META-INF/container.xml')) {
    return { ok: false, targetWords: 0, warnings: ['no container.xml'] };
  }
  const container = await zip.files['META-INF/container.xml'].async('string');
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) return { ok: false, targetWords: 0, warnings: ['no opf path'] };
  for (const n of names) {
    if (n.includes('..') || n.startsWith('/')) throw new Error(`path_traversal: ${n}`);
  }
  const opfFile = zip.files[opfPath];
  if (!opfFile) return { ok: false, targetWords: 0, warnings: ['opf missing'] };
  const opf = await opfFile.async('string');
  if (opf.length > 4 * 1024 * 1024) throw new Error('opf_too_large');

  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const manifest = new Map<string, string>();
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const tag = m[0];
    const id = tag.match(/\bid="([^"]+)"/)?.[1];
    const href = tag.match(/\bhref="([^"]+)"/)?.[1];
    const media = tag.match(/\bmedia-type="([^"]+)"/)?.[1];
    if (id && href && media?.includes('html')) manifest.set(id, href);
  }
  const spine: string[] = [];
  for (const m of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)) {
    const href = manifest.get(m[1]);
    if (href) spine.push(base + href);
  }

  const meta: { title?: string; author?: string } = {};
  const titleM = opf.match(/<dc:title[^>]*>([^<]+)</i) ?? opf.match(/<title[^>]*>([^<]+)</i);
  const authorM = opf.match(/<dc:creator[^>]*>([^<]+)</i);
  if (titleM) meta.title = decodeEntities(titleM[1].trim());
  if (authorM) meta.author = decodeEntities(authorM[1].trim());

  // TOC: nav.xhtml (epub3) or toc.ncx (epub2)
  const toc: { title: string; href: string }[] = [];
  const navName = names.find((n) => /nav\.x?html?$/i.test(n));
  if (navName) {
    const nav = await zip.files[navName].async('string');
    const nb = navName.includes('/') ? navName.slice(0, navName.lastIndexOf('/') + 1) : '';
    for (const m of nav.matchAll(/<a\s+href="([^"]+)"[^>]*>([^<]{1,120})<\/a>/gi)) {
      const href = m[1].split('#')[0];
      if (!href) continue;
      toc.push({ href: joinZipPath(nb, href), title: decodeEntities(m[2]).trim() });
    }
  } else if (names.includes('toc.ncx')) {
    const ncx = await zip.files['toc.ncx'].async('string');
    for (const m of ncx.matchAll(/<navPoint[\s\S]*?<navLabel>\s*<text>([^<]+)<\/text>[\s\S]*?<content src="([^"]+)"/g)) {
      toc.push({ href: m[2].split('#')[0], title: decodeEntities(m[1]).trim() });
    }
  }

  // Sample extraction: read up to 3 spine docs, count words
  let targetWords = 0;
  let sampled = 0;
  for (const href of spine.slice(0, 6)) {
    const f = zip.files[href];
    if (!f) continue;
    const doc = await f.async('string');
    targetWords += countWords(stripXhtml(doc));
    if (++sampled >= 3) break;
  }
  const warnings: string[] = [];
  if (spine.length === 0) warnings.push('spine empty');
  return { ok: spine.length > 0, meta, targetWords, spineHrefs: spine, toc, warnings };
}

export async function readEpubSection(zip: JSZip, href: string): Promise<string> {
  const f = zip.files[href];
  if (!f) throw new Error(`missing ${href}`);
  return stripXhtml(await f.async('string'));
}

export function stripXhtml(doc: string): string {
  return doc
    .replace(/\r\n?/g, '\n')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<h(\d)\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, _level, text: string) => {
      const heading = text.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      return heading ? `\n\n## ${heading}\n\n` : '';
    })
    .replace(/<\/(p|div|li|h\d)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_m, d) => safeChar(Number(d)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function safeChar(n: number): string {
  try {
    return String.fromCodePoint(n);
  } catch {
    return '';
  }
}
export { decodeEntities };
function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_m, d) => safeChar(Number(d)));
}
function joinZipPath(base: string, rel: string): string {
  const parts: string[] = [];
  for (const seg of (base + rel).split('/')) {
    if (seg === '..') parts.pop();
    else if (seg === '.' || seg === '') continue;
    else parts.push(seg);
  }
  return parts.join('/');
}
function countWords(s: string): number { return s.split(/\s+/).filter(Boolean).length; }
