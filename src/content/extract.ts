/**
 * HTML → clean text blocks, preserving headings as structure.
 * Shared by verification page classification and the reader. No markup survives
 * beyond heading levels; we never fabricate structure that isn't in the source.
 */

import { parse, HTMLElement } from 'node-html-parser';

export interface HtmlSection {
  kind: 'chapter' | 'heading' | 'implicit';
  title?: string;
  level?: number;
  blocks: string[];          // paragraphs
}

export interface ExtractedText {
  sections: HtmlSection[];
  wordCount: number;
  headings: number;
  links: string[];           // hrefs on the page (for downstream file-link checks)
  title?: string;
}

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'form', 'nav', 'header', 'footer', 'aside']);

export function extractHtml(html: string): ExtractedText {
  const root = parse(html, { blockTextElements: { script: true, style: true, pre: true } });
  const body = root.querySelector('body') ?? root;

  const title = normalizeSpace(root.querySelector('title')?.text ?? '');

  const links = body
    .querySelectorAll('a[href]')
    .map((a) => a.getAttribute('href') ?? '')
    .filter((h) => h.length > 0);

  const sections: HtmlSection[] = [];
  let headings = 0;
  let current: HtmlSection = { kind: 'implicit', blocks: [] };

  const walk = (node: HTMLElement, depth: number): void => {
    if (node.nodeType !== 1) return;
    const tag = node.rawTagName?.toLowerCase() ?? '';
    if (SKIP.has(tag) || depth > 24) return;
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      flush();
      const t = normalizeSpace(node.text);
      if (t.length >= 3 && t.length <= 160) {
        headings++;
        current = { kind: 'chapter', title: t, level: Number(tag[1]), blocks: [] };
        return;
      }
      return;
    }
    if (tag === 'h4' || tag === 'h5' || tag === 'h6') {
      const t = normalizeSpace(node.text);
      if (t.length >= 3 && t.length <= 160) {
        flush();
        current = { kind: 'heading', title: t, level: Number(tag[1]), blocks: [] };
        headings++;
      }
      return;
    }
    if (tag === 'p' || tag === 'blockquote') {
      const text = normalizeSpace(node.text);
      if (text.length >= 20) current.blocks.push(text);
      return;
    }
    if (tag === 'li') {
      const text = normalizeSpace(node.text);
      if (text.length >= 20) current.blocks.push('• ' + text);
      return;
    }
    for (const child of node.childNodes) {
      if (child instanceof HTMLElement) walk(child, depth + 1);
    }
  };

  function flush(): void {
    const words = current.blocks.join(' ').split(/\s+/).filter(Boolean).length;
    if (words === 0) return;
    if (current.kind !== 'implicit' && sections.length > 0 && sections.at(-1)?.kind === 'implicit' && sections.at(-1)!.blocks.length < 3) {
      // fold tiny implicit preamble into the upcoming section
      current.blocks.unshift(...sections.pop()!.blocks);
    }
    sections.push(current);
    current = { kind: 'implicit', blocks: [] };
  }

  for (const child of body.childNodes) {
    if (child instanceof HTMLElement) walk(child, 0);
    else if (child.nodeType === 3) { /* stray text handled by paragraphs */ }
  }
  flush();

  const wordCount = sections.reduce((n, s) => n + s.blocks.join(' ').split(/\s+/).filter(Boolean).length, 0);
  return { sections, wordCount, headings, links: [...new Set(links)], title: title || undefined };
}

export function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
