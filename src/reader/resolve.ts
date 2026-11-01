/**
 * Landing-page resolution: details/ebook pages name a book, not its text.
 * Pure URL mapping — the fetches live in open.ts.
 */

export type Resolved =
  | { kind: 'archive'; itemId: string }
  | { kind: 'gutenberg'; ebookId: string }
  | { kind: 'none' };

/** Map known landing-page URL shapes to a resolvable content source. */
export function parseLanding(url: string): Resolved {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'none' };
  }
  const host = u.hostname.replace(/^www\./, '');
  if (host === 'archive.org' || host.endsWith('.archive.org')) {
    const m = u.pathname.match(/^\/(?:details|stream|download)\/([^/]+)/);
    if (m) return { kind: 'archive', itemId: decodeURIComponent(m[1]) };
  }
  if (host === 'gutenberg.org' || host.endsWith('.gutenberg.org')) {
    const m = u.pathname.match(/^\/ebooks?\/(\d+)/);
    if (m) return { kind: 'gutenberg', ebookId: m[1] };
  }
  return { kind: 'none' };
}

/** Best readable file from an archive.org item file list. Prefers plain text, then epub, then pdf. */
export function pickArchiveFile(files: { name: string; format?: string; size?: string }[]): string | undefined {
  const score = (f: { name: string; format?: string }): number => {
    const n = f.name.toLowerCase();
    if (n.endsWith('.txt') || f.format === 'txt') return 0;
    if (n.endsWith('.epub') || f.format === 'epub') return 1;
    if (n.endsWith('.pdf') || f.format === 'pdf') return 2;
    return 99;
  };
  const candidates = files
    .filter((f) => score(f) < 99)
    .sort((a, b) => score(a) - score(b) || Number(a.size ?? 0) - Number(b.size ?? 0));
  // among plain texts, the djvu-derived full text is the real book body
  const txt = candidates.filter((f) => score(f) === 0);
  const djvu = txt.find((f) => /_djvu\.txt$/i.test(f.name));
  return (djvu ?? candidates[0])?.name;
}

export function archiveDownloadUrl(itemId: string, fileName: string): string {
  return `https://archive.org/download/${encodeURIComponent(itemId)}/${fileName.split('/').map(encodeURIComponent).join('/')}`;
}

export function gutenbergTextUrl(ebookId: string): string {
  return `https://www.gutenberg.org/cache/epub/${ebookId}/pg${ebookId}.txt`;
}
