import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';

export function hasPoppler(): Promise<boolean> {
  return promisify(execFile)('pdftoppm', ['-v'], { timeout: 1500, windowsHide: true }).then(() => true, () => false);
}

/** A 160×100 point diagram with body text above it and a caption below it. */
export function makePdfWithVectorFigure(options: { clip?: string; caption?: string; page?: string; drawingText?: string; mixed?: boolean } = {}): Buffer {
  const stream = [
    'BT /F1 12 Tf 20 170 Td (Body words) Tj ET',
    `q ${options.clip ?? '20 50 160 100 re W n'}`,
    '0.1 0.3 0.8 rg 30 60 45 40 re f',
    '0 0 0 RG 1.5 w 90 60 m 150 130 l S',
    '90 130 m 150 60 l S',
    '35 115 m 155 115 l S',
    options.drawingText ?? '',
    options.mixed ? 'q 20 0 0 20 65 70 cm /Im1 Do Q' : '',
    'Q',
    `BT /F1 10 Tf 20 30 Td (${options.caption ?? 'Figure 1.1 Vector network'}) Tj ET`,
    options.mixed ? 'q 20 0 0 20 160 165 cm /Im1 Do Q' : '',
  ].join('\n');
  const image = options.mixed ? '/XObject << /Im1 6 0 R >>' : '';
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] ${options.page ?? ''} /Resources << /Font << /F1 5 0 R >> ${image} >> /Contents 4 0 R >>`),
    Buffer.from(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  if (options.mixed) {
    const bytes = deflateSync(Buffer.alloc(32 * 32 * 3, 255));
    objects.push(Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${bytes.length} >>\nstream\n`),
      bytes, Buffer.from('\nendstream'),
    ]));
  }
  let pdf = Buffer.from('%PDF-1.4\n');
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${offsets.length} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
  }
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) tail += `${String(offset).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(tail)]);
}

/** A body paragraph, an interior large-font heading, and another body paragraph. */
export function makePdfWithStyledHeading(): Buffer {
  const stream = [
    'BT /F1 10 Tf 20 180 Td (The network carries packets between connected hosts.) Tj',
    '0 -16 Td (Routers inspect addresses before forwarding each packet.) Tj',
    '0 -30 Td /F2 16 Tf (Network Layer) Tj',
    '0 -30 Td /F1 10 Tf (This layer provides logical addressing across multiple links.) Tj',
    '0 -16 Td (It also selects routes through the network.) Tj ET',
  ].join('\n');
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 220] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>'),
    Buffer.from(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'),
  ];
  let pdf = Buffer.from('%PDF-1.4\n');
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, Buffer.from(`${offsets.length} 0 obj\n`), object, Buffer.from('\nendobj\n')]);
  }
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) tail += `${String(offset).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(tail)]);
}
