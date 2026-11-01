declare module 'pdf-parse/lib/pdf-parse.js' {
  interface PdfParsed {
    numpages: number;
    numrender: number;
    info: unknown;
    metadata: unknown;
    version: unknown;
    text: string;
  }
  function parse(data: Buffer, options?: unknown): Promise<PdfParsed>;
  export default parse;
}
