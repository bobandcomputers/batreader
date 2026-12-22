/**
 * EPUB → ReaderDocument. Structure from spine; TOC carried through when present.
 * Never fabricates chapters: sections without TOC anchors are implicit.
 */

import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { parse } from 'node-html-parser';
import type { DocImage, ReaderDocument } from '../doc-model.js';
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
  const imageTypes = new Map<string, string>();
  let navHref: string | undefined;
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = m[0].match(/\bid="([^"]+)"/)?.[1];
    const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
    const media = m[0].match(/\bmedia-type="([^"]+)"/)?.[1];
    if (id && href && media?.toLowerCase().includes('html')) manifest.set(id, href);
    if (href && media?.toLowerCase().startsWith('image/')) {
      const imageType = safeImageType(media, href);
      if (imageType) imageTypes.set(joinPath(base, decodeHref(href)), imageType);
    }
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
    const imageNodes = parse(xhtml).querySelectorAll('img, image');
    const foundImages: DocImage[] = [];
    let nodeIndex = 0;
    const markedXhtml = xhtml.replace(/<(img|image)\b[^>]*>/gi, (tag) => {
      const node = imageNodes[nodeIndex++];
      if (!node) return tag;
      const rawHref = node.getAttribute('src') ?? node.getAttribute('href') ?? node.getAttribute('xlink:href');
      const resource = rawHref ? resolveImagePath(entry.href, rawHref) : undefined;
      const mediaType = resource ? imageTypes.get(resource) ?? safeImageType('', resource) : undefined;
      if (!resource || !mediaType || !zip.files[resource]) {
        const alt = (node.getAttribute('alt') ?? node.getAttribute('aria-label') ?? '').trim();
        return alt ? `</p><p>${escapeHtml(alt)}</p><p>` : tag;
      }
      const marker = `__BATREADER_IMAGE_${foundImages.length}__`;
      const alt = (node.getAttribute('alt') ?? node.getAttribute('aria-label') ?? '').trim();
      const width = positiveDimension(node.getAttribute('width'));
      const height = positiveDimension(node.getAttribute('height'));
      foundImages.push({
        id: createHash('sha256').update(resource).digest('hex').slice(0, 32),
        alt,
        caption: figureCaption(node),
        afterBlock: 0,
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        mediaType,
        resource,
      });
      return `</p><p>${marker}</p><p>`;
    });
    const text = stripXhtml(markedXhtml.replace(/<figure\b[^>]*>([\s\S]*?)<\/figure>/gi, (_figure, contents: string) =>
      `<figure>${/__BATREADER_IMAGE_\d+__/.test(contents) ? contents.replace(/<figcaption\b[^>]*>[\s\S]*?<\/figcaption>/gi, '') : contents}</figure>`));
    const blocks: string[] = [];
    const images: DocImage[] = [];
    for (const part of text.split(/\n\s*\n+/).map(block => block.trim()).filter(Boolean)) {
      const marker = part.match(/^__BATREADER_IMAGE_(\d+)__$/);
      if (marker) {
        const image = foundImages[Number(marker[1])];
        if (image) { image.afterBlock = blocks.length; images.push(image); }
      } else blocks.push(part);
    }
    // Illustrated covers and title pages often have only an image description.
    if (!blocks.length) {
      for (const image of imageNodes) {
        const alt = image.getAttribute('alt')?.trim();
        if (alt && !image.getAttribute('src') && !image.getAttribute('href') && !image.getAttribute('xlink:href')) blocks.push(alt);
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
      images.forEach(image => { image.afterBlock = Math.max(0, image.afterBlock - 2); });
    } else if (sectionTitle && blocks[0]?.replace(/^## /, '').replace(/\s+/g, ' ').toLowerCase() === sectionTitle.toLowerCase()) {
      blocks.shift();
      images.forEach(image => { image.afterBlock = Math.max(0, image.afterBlock - 1); });
    }
    if (!sectionTitle && !blocks.length && !images.length) continue;
    if (sectionTitle) toc.push({ title: entry.title ?? sectionTitle, sectionIdx: sections.length });
    sections.push({
      stableId: stableIdFor(bookId, i, entry.href),
      kind: sectionTitle ? 'chapter' : 'implicit',
      title: sectionTitle,
      blocks,
      ...(images.length ? { images } : {}),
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

function decodeHref(href: string): string {
  try { return decodeURIComponent(href.split(/[?#]/, 1)[0]!); }
  catch { return href.split(/[?#]/, 1)[0]!; }
}

function resolveImagePath(chapterHref: string, rawHref: string): string | undefined {
  const href = decodeHref(rawHref.trim());
  if (!href || href.startsWith('/') || href.startsWith('\\') || /^(?:[a-z]+:|\/\/)/i.test(href)) return;
  const base = chapterHref.includes('/') ? chapterHref.slice(0, chapterHref.lastIndexOf('/') + 1) : '';
  const resource = joinPath(base, href);
  return resource && !resource.includes('\\') ? resource : undefined;
}

function safeImageType(mediaType: string, href: string): string | undefined {
  const type = mediaType.toLowerCase().split(';', 1)[0]!.trim();
  const extension = href.toLowerCase().split(/[?#]/, 1)[0]!.split('.').pop();
  const inferred = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' } as Record<string, string>)[extension ?? ''];
  const resolved = type.startsWith('image/') ? type : inferred;
  return resolved && ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml'].includes(resolved) ? resolved : undefined;
}

function positiveDimension(value: string | undefined): number | undefined {
  const n = Number(value?.replace(/px$/i, ''));
  return Number.isFinite(n) && n > 0 && n <= 20_000 ? Math.round(n) : undefined;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function figureCaption(node: any): string | undefined {
  let parent = node.parentNode;
  while (parent) {
    if (String(parent.tagName ?? '').toLowerCase() === 'figure') {
      const caption = parent.querySelector('figcaption')?.text.replace(/\s+/g, ' ').trim();
      return caption || undefined;
    }
    parent = parent.parentNode;
  }
  return undefined;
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
