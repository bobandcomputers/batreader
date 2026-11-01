/** Magic-byte sniffing. Never trust extension or Content-Type alone. */

export type FileKind = 'epub' | 'pdf' | 'zip' | 'html' | 'text' | 'djvu' | 'binary' | 'unknown';

export function sniff(bytes: Uint8Array | undefined, contentType?: string): FileKind {
  if (bytes && bytes.length >= 4) {
    const b = bytes;
    const ascii = (n: number, off = 0) => String.fromCharCode(...b.slice(off, off + n));
    if (ascii(4) === '%PDF') return 'pdf';
    if (b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07)) return 'zip'; // epub/zip — refine via content
    if (ascii(8) === 'AT&TFORM') return 'djvu';
    const head = new TextDecoder('utf-8', { fatal: false }).decode(b.slice(0, 512)).trimStart().toLowerCase();
    if (head.startsWith('<!doctype html') || head.startsWith('<html') || /<\s*(html|head|body|div|p|meta)/.test(head.slice(0, 200)))
      return 'html';
    if (isMostlyText(b)) return 'text';
    return 'binary';
  }
  if (contentType) {
    const ct = contentType.toLowerCase();
    if (ct.includes('text/html')) return 'html';
    if (ct.includes('pdf')) return 'pdf';
    if (ct.includes('epub') || ct.includes('zip')) return 'epub';
    if (ct.startsWith('text/')) return 'text';
  }
  return 'unknown';
}

/** Refine a zip container: does it carry an EPUB structure? */
export function looksLikeEpubZip(nameList: string[]): boolean {
  return nameList.some((n) => n === 'META-INF/container.xml');
}

export function isMostlyText(b: Uint8Array): boolean {
  const n = Math.min(b.length, 1024);
  let printable = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i];
    if (c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && c < 0x7f) || c >= 0xa0) printable++;
  }
  return printable / n > 0.9;
}
