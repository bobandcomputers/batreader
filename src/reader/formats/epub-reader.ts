/**
 * EPUB → ReaderDocument. Structure from spine; TOC carried through when present.
 * Never fabricates chapters: sections without TOC anchors are implicit.
 */

import JSZip from 'jszip';
import type { ReaderDocument } from '../doc-model.js';
import { stableIdFor } from '../doc-model.js';
import { stripXhtml } from '../../verify/epub.js';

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
  for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
    const id = m[0].match(/\bid="([^"]+)"/)?.[1];
    const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
    const media = m[0].match(/\bmedia-type="([^"]+)"/)?.[1];
    if (id && href && media?.includes('html')) manifest.set(id, href);
  }
  const spineHrefs: string[] = [];
  for (const m of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)) {
    const href = manifest.get(m[1]);
    if (href) spineHrefs.push(joinPath(base, href));
  }
  if (!spineHrefs.length) throw new Error('epub spine empty');

  const title = opf.match(/<dc:title[^>]*>([^<]+)</i)?.[1]?.trim();
  const author = opf.match(/<dc:creator[^>]*>([^<]+)</i)?.[1]?.trim();

  // TOC titles keyed by normalized href
  const tocTitles = new Map<string, string>();
  const toc: { title: string; sectionIdx: number }[] = [];
  const navName = names.find((n) => /nav\.x?html?$/i.test(n));
  if (navName) {
    const nav = await zip.files[navName]!.async('string');
    for (const m of nav.matchAll(/<a\s+href="([^"]+)"[^>]*>([^<]{1,120})<\/a>/gi)) {
      const rel = m[1].split('#')[0];
      if (!rel) continue;
      tocTitles.set(normalizeHref(joinPath(base, rel)), m[2].trim());
    }
  } else if (zip.files['toc.ncx']) {
    const ncx = await zip.files['toc.ncx'].async('string');
    for (const m of ncx.matchAll(/<navPoint[\s\S]*?<navLabel>\s*<text>([^<]+)<\/text>[\s\S]*?<content src="([^"]+)"/g)) {
      tocTitles.set(normalizeHref(joinPath(base, m[2].split('#')[0])), m[1].trim());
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
    const text = stripXhtml(await file.async('string'));
    const blocks = text.split(/\n\n+/).filter(Boolean);
    const isChapter = !!entry.title || /^## /.test(blocks[0] ?? '');
    let sectionTitle = entry.title;
    if (!sectionTitle && blocks[0]?.startsWith('## ')) sectionTitle = blocks[0].slice(3).trim();
    if (blocks.length === 0) continue;
    sections.push({
      stableId: stableIdFor(bookId, i, entry.href),
      kind: !sectionTitle ? 'implicit' : isChapter ? 'chapter' : 'heading',
      title: sectionTitle,
      blocks,
      page: undefined,
    });
  }
  for (let i = 0; i < sections.length; i++) {
    if (sections[i].title) toc.push({ title: sections[i].title!, sectionIdx: i });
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
