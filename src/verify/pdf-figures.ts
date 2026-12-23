import { FIGURE_DPI, type PdfCrop } from './pdf-crop.js';

export interface PdfFigure { alt: string; crop: PdfCrop }
export interface PageFigures {
  byOperator: Map<number, PdfFigure>;
  /** Raster pieces already included in a rendered diagram. */
  covered: Set<number>;
}

type Box = [left: number, bottom: number, right: number, top: number];
interface Region { box: Box; operator: number; paints: number }
interface GraphicsState { matrix: number[]; region?: Region }
interface Line { left: number; right: number; y: number; text: string }
interface PdfTextItem { str: string; transform: number[]; width: number }
interface PdfPageGeometry {
  view: number[];
  pageNumber: number;
  getViewport(scale: number): { transform: number[]; width: number; height: number };
}
interface PdfOperators { fnArray: number[]; argsArray: unknown[] }
interface PdfGraphics {
  OPS: Record<string, number>;
  PDFJS: { Util: {
    transform(matrix: number[], transform: number[]): number[];
    getAxialAlignedBoundingBox(box: Box, transform: number[]): Box;
  } };
}

function textLines(items: PdfTextItem[]): Line[] {
  // Caption numbers and descriptions often use different fonts on the same baseline.
  const lines = new Map<number, Line>();
  for (const { str, transform, width } of items) {
    if (!str) continue;
    const x = transform[4];
    const y = transform[5];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width)) continue;
    const key = Math.round(y * 2);
    const line = lines.get(key) ?? { left: x, right: x, y, text: '' };
    line.left = Math.min(line.left, x);
    line.right = Math.max(line.right, x + width);
    line.text += str;
    lines.set(key, line);
  }
  return [...lines.values()];
}

function captionGap([left, bottom, right, top]: Box, caption: Line): number {
  if (left >= caption.right || right <= caption.left) return Infinity;
  const gap = Math.max(bottom - caption.y, caption.y - top);
  return gap >= 5 && gap <= 50 ? gap : Infinity;
}

/** Match clipped drawings to nearby captions. A page clip, a painted rectangle,
 * or a reference to a figure in prose alone must never become a page screenshot. */
export function findVectorFigures(page: PdfPageGeometry, lib: PdfGraphics, ops: PdfOperators, items: PdfTextItem[]): PageFigures | undefined {
  const lines = textLines(items);
  const captions = lines.filter(line => /^\s*Fig(?:ure|\.)?\s*\d+(?:\.\d+)*[a-z]?\b/i.test(line.text));
  if (!captions.length) return;
  const prose = lines.filter(line => line.text.trim().split(/\s+/).length >= 10);
  const { OPS, PDFJS: { Util } } = lib;
  const { fnArray, argsArray } = ops;
  const [x0, y0, x1, y1] = page.view;
  const regions = new Map<string, Region>();
  const rasters = new Map<number, Box>();
  const stack: GraphicsState[] = [];
  let state: GraphicsState = { matrix: [1, 0, 0, 1, 0, 0] };
  const paints = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke,
    OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke, OPS.shadingFill]);

  // A diagram can be drawn in many save/clip/restore groups. Count actual
  // paints in their shared bounds, including nested transforms and form objects.
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push(state);
      state = { ...state };
      if (fn === OPS.paintFormXObjectBegin && Array.isArray(args) && Array.isArray(args[0])) state.matrix = Util.transform(state.matrix, args[0]);
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) {
      state = stack.pop() ?? state;
    } else if (fn === OPS.transform && Array.isArray(args) && args.length === 6) {
      state.matrix = Util.transform(state.matrix, args);
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
      rasters.set(i, Util.getAxialAlignedBoundingBox([0, 0, 1, 1], state.matrix));
    } else if (state.region && paints.has(fn)) {
      state.region.paints++;
    } else if (fn === OPS.constructPath && (fnArray[i + 1] === OPS.clip || fnArray[i + 1] === OPS.eoClip)) {
      if (!Array.isArray(args) || !Array.isArray(args[0]) || args[0].length !== 1 || args[0][0] !== OPS.rectangle ||
          !Array.isArray(args[1]) || args[1].length !== 4 || !args[1].every(Number.isFinite)) continue;
      const [x, y, w, h] = args[1];
      const box: Box = Util.getAxialAlignedBoundingBox([x, y, x + w, y + h], state.matrix);
      const [left, bottom, right, top] = box;
      const width = right - left;
      const height = top - bottom;
      // Reject page-sized margins and small decorative boxes even on small pages.
      if (!box.every(Number.isFinite) || left < x0 || bottom < y0 || right > x1 || top > y1 ||
          width < 45 || height < 35 || width * height < 4000 || width * height > (x1 - x0) * (y1 - y0) * .75 ||
          !captions.some(caption => Number.isFinite(captionGap(box, caption)))) continue;
      const key = box.map(Math.round).join(',');
      state.region = regions.get(key) ?? { box, operator: i, paints: 0 };
      regions.set(key, state.region);
    }
  }

  const byOperator = new Map<number, PdfFigure>();
  const covered = new Set<number>();
  const viewport = page.getViewport(FIGURE_DPI / 72);
  const drawings = [...regions.values()].filter(({ box: [left, bottom, right, top], paints }) => {
    if (paints < 4) return false;
    // Some decorative boxes enclose paragraphs. Short labels are normal in diagrams.
    let longLines = 0;
    for (const line of prose) {
      if (line.y >= bottom && line.y <= top && line.left >= left && line.right <= right &&
          line.right - line.left >= (right - left) * .65 && ++longLines >= 2) return false;
    }
    return true;
  });
  for (const caption of captions) {
    let best: Region | undefined;
    let gap = Infinity;
    for (const region of drawings) {
      const distance = captionGap(region.box, caption);
      if (distance < gap || (best && distance === gap && region.paints > best.paints)) {
        best = region;
        gap = distance;
      }
    }
    if (!best || byOperator.has(best.operator)) continue;
    // Use PDF.js's viewport transform for crop-box offsets, rotation and the Y flip.
    const [left, top, right, bottom] = Util.getAxialAlignedBoundingBox(best.box, viewport.transform);
    const x = Math.max(0, Math.floor(left));
    const y = Math.max(0, Math.floor(top));
    const width = Math.ceil(Math.min(viewport.width, right)) - x;
    const height = Math.ceil(Math.min(viewport.height, bottom)) - y;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width * height > 12_000_000) continue;
    const crop = { page: page.pageNumber, x, y, width, height };
    byOperator.set(best.operator, { crop, alt: caption.text.replace(/\s+/g, ' ').trim() });
    for (const [index, [l, b, r, t]] of rasters) {
      if (l >= best.box[0] && b >= best.box[1] && r <= best.box[2] && t <= best.box[3]) covered.add(index);
    }
  }
  return byOperator.size ? { byOperator, covered } : undefined;
}
