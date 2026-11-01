/**
 * HTML page classification — evidence-gated, all heuristics recorded.
 * Decides: full_book / partial / metadata_only / other_link / gated.
 * Never labels uncertainty as verified.
 */

import { extractHtml, type ExtractedText } from '../content/extract.js';

export interface PageSignals {
  kind: import('./types.js').ContentKind;
  evidence: string[];
  wordCount: number;
  headings: number;
  fileLinks: { url: string; format: string }[];
  gated: boolean;
  webReader: boolean;
}

const PAYWALL = /(paywall|subscribe (now|to read)|create (a )?(free )?account to (continue|read)|sign (in|up) to (read|continue)|access denied|register to read|premium content|skip ad|enable javascript)/i;
const PURCHASE = /(add to (cart|basket)|buy (now|now at)|shop now|\$\d+\.\d{2}(?=.{0,20}(add|buy))|checkout|kindle edition|hardcover|paperback|audiobook 免费|free with (trial|membership)|start your free trial|read with our (free )?app)/i;
const PREVIEW = /(\b(excerpt|sample|preview|first chapter|chapter (one|1\b)|sneak peek|look inside|limited preview)\b)|preview available|sample chapter/i;
const CHAPTER_LINK = /(chapter[-_ ]?\d+|\/chapter|part[-_ ]?\d+|section[-_ ]?\d+)/i;
const READY_HINT = /\btable of contents\b|\bchapters?\b/i;
const FILE_EXT = /\.(epub|pdf|mobi|azw3?|txt)([?#]|$)/i;

function formatOf(url: string): string {
  const m = url.match(FILE_EXT);
  return m ? m[1].toLowerCase() : 'link';
}

export function classifyPage(extracted: ExtractedText, htmlHints: string): PageSignals {
  const evidence: string[] = [];
  const { wordCount: words, headings, links } = extracted;
  evidence.push(`words ${words}`, `headings ${headings}`);

  const htmlText = htmlHints;
  const gated = PAYWALL.test(htmlText);
  const purchase = PURCHASE.test(htmlText);
  const previewHint = PREVIEW.test(htmlText);
  const chapterLinks = links.filter((l) => CHAPTER_LINK.test(l));
  const fileLinks = links.filter((l) => FILE_EXT.test(decodeURI(l))).map((u) => ({ url: decodeIfSafe(u), format: formatOf(u) }));
  evidence.push(`chapter_links ${chapterLinks.length}`);
  if (fileLinks.length) evidence.push(`file_links ${fileLinks.map((f) => f.format).join('+')}`);
  if (purchase) evidence.push('purchase_ui');
  if (previewHint) evidence.push('preview_markers');
  if (gated) evidence.push('gate_detected');

  let kind: import('./types.js').ContentKind;
  if (gated && words < 3000) {
    kind = 'metadata_only';
  } else if (words >= 8000 && headings >= 3 && !purchase) {
    kind = 'full_book';
  } else if (words >= 3000 && (headings >= 3 || chapterLinks.length >= 3)) {
    kind = purchase ? 'partial' : 'full_book';
  } else if (words >= 500 && (chapterLinks.length >= 2 || previewHint || READY_HINT.test(htmlText))) {
    kind = 'partial';
  } else if (fileLinks.length >= 1) {
    kind = 'other_link';
  } else if (words >= 150 && !purchase) {
    kind = 'partial';
  } else {
    kind = 'metadata_only';
  }
  const webReader = chapterLinks.length >= 5 || (kind === 'full_book' && headings >= 3);
  return { kind, evidence, wordCount: words, headings, fileLinks, gated: gated || (purchase && words < 3000), webReader };
}

function decodeIfSafe(u: string): string {
  try {
    return decodeURI(u);
  } catch {
    return u;
  }
}
