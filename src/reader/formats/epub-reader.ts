/**
 * EPUB → ReaderDocument. Structure from spine; TOC carried through when present.
 * Never fabricates chapters: sections without TOC anchors are implicit.
 */

import JSZip from 'jszip';
import { parse } from 'node-html-parser';
import type { ReaderDocument } from '../doc-model.js';
import { stableIdFor } from '../doc-model.js';
import { stripXhtml, decodeEntities } from '../../verify/epub.js';

interface SpineEntry { href: string; title?: string }

export async function readEpubContent(bookId: string, bytes: Uint8Array): Promise<ReaderDocument> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const container = zip.files['META-INF/container.xml'];
  if (!container) throw new Error('epub missing container.xml');
  const opfPath = (await container.async('string')).match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new Error('epub missing opf path');
  const opf = await zip.files[opfPath].async('string');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';

  const manifest = new Map<string, string>();
  let navHref: string | undefined;
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = m[0].match(/\bid="([^"]+)"/)?.[1];
    const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
    const media = m[0].match(/\bmedia-type="([^"]+)"/)?.[1];
    if (id && href && media?.includes('html')) manifest.set(id, href);
    // the epub3 nav document is declared by properties="nav" in the manifest —
    // its FILENAME is arbitrary (toc.xhtml, content-toc.xhtml, …)
    if (/\bnav\b/.test(m[0].match(/\bproperties="([^"]*)"/)?.[1] ?? '')) navHref = href;
  }
  const spineHrefs: string[] = [];
  for (const m of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)) {
    const href = manifest.get(m[1]);
    if (href) spineHrefs.push(joinPath(base, href));
  }
  if (!spineHrefs.length) throw new Error('epub spine empty');

  const title = decodeEntities(opf.match(/<dc:title[^>]*>([^<]+)</i)?.[1]?.trim() ?? '') || undefined;
  const author = decodeEntities(opf.match(/<dc:creator[^>]*>([^<]+)</i)?.[1]?.trim() ?? '') || undefined;

  // TOC titles keyed by normalized href. The nav document comes from the
  // manifest's properties="nav" (epub3) or a nav-named file; the NCX (epub2)
  // may live in ANY directory (OEBPS/toc.ncx is the common layout), and its
  // `content src` hrefs resolve relative to the NCX's own directory.
  const tocTitles = new Map<string, string>();
  const toc: { title: string; sectionIdx: number }[] = [];
  const navName = navHref ? joinPath(base, navHref) : names.find((n) => /nav\.x?html?$/i.test(n));
  if (navName && zip.files[navName]) {
    const nav = parse(await zip.files[navName]!.async('string'));
    const navBase = navName.slice(0, navName.lastIndexOf('/') + 1);
    // Page lists and landmarks often point at exactly the same files as chapters.
    const lists = nav.querySelectorAll('nav');
    const tocNav = lists.find(list => list.getAttribute('epub:type')?.split(/\s+/).includes('toc') || list.getAttribute('role') === 'doc-toc')
      ?? lists.find(list => !list.getAttribute('epub:type') && !list.getAttribute('role'))
      ?? (lists.length ? undefined : nav);
    for (const link of tocNav?.querySelectorAll('a[href]') ?? []) {
      const rel = link.getAttribute('href')?.split('#')[0];
      const label = link.text.replace(/\s+/g, ' ').trim();
      if (!rel || !label) continue;
      const href = normalizeHref(joinPath(navBase, rel));
      if (!tocTitles.has(href)) tocTitles.set(href, label);
    }
  }
  if (tocTitles.size === 0) {
    const ncxName = names.find((n) => /toc\.ncx$/i.test(n)) ?? names.find((n) => /\.ncx$/i.test(n));
    if (ncxName) {
      const ncxBase = ncxName.includes('/') ? ncxName.slice(0, ncxName.lastIndexOf('/') + 1) : '';
      const ncx = await zip.files[ncxName]!.async('string');
      // only the navMap holds chapter titles — a pageList section repeats the
      // same hrefs labeled with PRINTED PAGE NUMBERS ('i', '13', …), which
      // would overwrite the real titles
      const navMap = ncx.match(/<navMap[^>]*>([\s\S]*?)<\/navMap>/)?.[1] ?? ncx;
      for (const m of navMap.matchAll(/<navPoint[\s\S]*?<navLabel>\s*<text>([^<]+)<\/text>[\s\S]*?<content src="([^"]+)"/g)) {
        tocTitles.set(normalizeHref(joinPath(ncxBase, m[2].split('#')[0])), decodeEntities(m[1]).trim());
      }
    }
  }


  const sections: ReaderDocument['sections'] = [];
  const spine: SpineEntry[] = [];
  for (const href of spineHrefs) {
    const norm = normalizeHref(href);
    spine.push({ href, title: tocTitles.get(href) ?? tocTitles.get(norm) });
  }
  for (let i = 0; i < spine.length; i++) {
    const entry = spine[i];
    const file = zip.files[entry.href];
    if (!file) continue;
    const xhtml = await file.async('string');
    const text = stripXhtml(xhtml);
    const blocks = text.split(/\n\s*\n+/).map(block => block.trim()).filter(Boolean);
    // Illustrated covers and title pages often have only an image description.
    if (!blocks.length) {
      for (const image of parse(xhtml).querySelectorAll('img[alt]')) {
        const alt = image.getAttribute('alt')?.trim();
        if (alt) blocks.push(alt);
      }
    }
    const heading = blocks[0]?.startsWith('## ') ? blocks[0].slice(3) : undefined;
    let sectionTitle = entry.title ?? heading;
    // Some EPUBs put the chapter number in h1 and its title in the next
    // paragraph. Only combine them if the navigation label confirms both.
    const number = heading?.match(/^chapter\s+(\d+)$/i)?.[1];
    const subtitle = blocks[1]?.replace(/^## /, '').replace(/\s+/g, ' ');
    if (number && subtitle && entry.title === `${number} ${subtitle}`) {
      sectionTitle = `${heading}\n${subtitle}`;
      blocks.splice(0, 2);
    } else if (sectionTitle && blocks[0]?.replace(/^## /, '').replace(/\s+/g, ' ').toLowerCase() === sectionTitle.toLowerCase()) {
      blocks.shift();
    }
    if (!sectionTitle && !blocks.length) continue;
    if (sectionTitle) toc.push({ title: entry.title ?? sectionTitle, sectionIdx: sections.length });
    sections.push({
      stableId: stableIdFor(bookId, i, entry.href),
      kind: sectionTitle ? 'chapter' : 'implicit',
      title: sectionTitle,
      blocks,
      page: undefined,
    });
  }
  return {
    bookId, format: 'epub',
    meta: { title, author },
    toc: toc.slice(0, 200),
    sections,
    warnings: sections.length === 0 ? ['epub parsed but no readable sections found'] : [],
  };
}

function normalizeHref(h: string): string {
  return h.replace(/^\.\//, '').replace(/\/\.\//g, '/').toLowerCase();
}
function joinPath(base: string, rel: string): string {
  const parts: string[] = [];
  for (const seg of (base + rel).split('/')) {
    if (seg === '..') parts.pop();
    else if (seg === '.' || seg === '') continue;
    else parts.push(seg);
  }
  return parts.join('/');
}
