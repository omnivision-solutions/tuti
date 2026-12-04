/** A screenshot's marks: in the exported image's pixels, whatever size the canvas is shown at. */
export type Tool = "blur" | "box" | "arrow";
export type Point = { x: number; y: number };
export type Mark = { tool: Tool; from: Point; to: Point };

/** The longest side an exported screenshot keeps: sharp enough to read, well within the upload's size cap. */
export const MAX_SIDE = 1920;

/** The image's size once fitted within MAX_SIDE (never enlarged). */
export function fitted(width: number, height: number) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Where a pointer at (clientX, clientY) is in the image, on a canvas shown at `rect` (its CSS box), clamped to the image. */
export function toImage(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }, image: { width: number; height: number }): Point {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
  return {
    x: clamp(((clientX - rect.left) * image.width) / rect.width, image.width),
    y: clamp(((clientY - rect.top) * image.height) / rect.height, image.height),
  };
}

/** A mark's rectangle, whichever way it was dragged, in whole pixels. */
export function area({ from, to }: Mark) {
  const x = Math.round(Math.min(from.x, to.x));
  const y = Math.round(Math.min(from.y, to.y));
  return { x, y, width: Math.round(Math.max(from.x, to.x)) - x, height: Math.round(Math.max(from.y, to.y)) - y };
}

/** Lines thick enough to see on the image however big it is. */
export const lineWidth = (image: { width: number; height: number }) => Math.max(3, Math.round(Math.max(image.width, image.height) / 300));

/**
 * A blur's block: large next to the image (a 40th of its longest side, never under 16 px), so a mosaic of text can't be
 * read back, as a fine one can.
 */
export const blurBlock = (image: { width: number; height: number }) => Math.max(16, Math.round(Math.max(image.width, image.height) / 40));

/** A blur's rectangle grown out to whole blocks of the image's grid, within the image: no block is left a thin slice. */
export function blurArea(mark: Mark, image: { width: number; height: number }) {
  const rect = area(mark);
  const block = blurBlock(image);
  const x = Math.floor(rect.x / block) * block;
  const y = Math.floor(rect.y / block) * block;
  return {
    x,
    y,
    width: Math.min(image.width, Math.ceil((rect.x + rect.width) / block) * block) - x,
    height: Math.min(image.height, Math.ceil((rect.y + rect.height) / block) * block) - y,
  };
}

/** The arrow's two head strokes' ends, back from its point at `to`. */
export function arrowHead({ from, to }: Mark, size: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const end = (turn: number) => ({ x: to.x - size * Math.cos(angle + turn), y: to.y - size * Math.sin(angle + turn) });
  return [end(Math.PI / 6), end(-Math.PI / 6)];
}

/**
 * Pixelates `rect` of RGBA `data` (an image `width` pixels wide) in place: each block of `block` pixels becomes its
 * average colour, so what was there can't be read back.
 */
export function pixelate(data: Uint8ClampedArray, width: number, rect: { x: number; y: number; width: number; height: number }, block: number) {
  const height = data.length / 4 / width;
  const right = Math.min(width, rect.x + rect.width);
  const bottom = Math.min(height, rect.y + rect.height);
  for (let top = Math.max(0, rect.y); top < bottom; top += block) {
    for (let left = Math.max(0, rect.x); left < right; left += block) {
      const sum = [0, 0, 0, 0];
      let count = 0;
      const each = (visit: (index: number) => void) => {
        for (let y = top; y < Math.min(bottom, top + block); y++) {
          for (let x = left; x < Math.min(right, left + block); x++) {
            visit((y * width + x) * 4);
          }
        }
      };
      each((i) => {
        for (let c = 0; c < 4; c++) sum[c] += data[i + c];
        count++;
      });
      each((i) => {
        for (let c = 0; c < 4; c++) data[i + c] = Math.round(sum[c] / count);
      });
    }
  }
}

/** Draws `source` at the canvas's size with `marks` on it, in order (a later box shows over an earlier blur). */
export function render(context: CanvasRenderingContext2D, source: CanvasImageSource, marks: Mark[]) {
  const image = { width: context.canvas.width, height: context.canvas.height };
  // Cleared first: a transparent image would keep the marks drawn before (an undone one) showing through.
  context.clearRect(0, 0, image.width, image.height);
  context.drawImage(source, 0, 0, image.width, image.height);
  const line = lineWidth(image);
  context.lineWidth = line;
  context.strokeStyle = "#e11d48";
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const mark of marks) {
    if (mark.tool === "blur") {
      const rect = blurArea(mark, image);
      // None at all where it rounds to nothing (a drag along the edge, or within a pixel at a block's boundary): reading
      // an empty rectangle throws.
      if (rect.width > 0 && rect.height > 0) {
        const pixels = context.getImageData(rect.x, rect.y, rect.width, rect.height);
        pixelate(pixels.data, rect.width, { x: 0, y: 0, width: rect.width, height: rect.height }, blurBlock(image));
        context.putImageData(pixels, rect.x, rect.y);
      }
    } else if (mark.tool === "box") {
      const rect = area(mark);
      context.strokeRect(rect.x, rect.y, rect.width, rect.height);
    } else {
      const [left, right] = arrowHead(mark, line * 5);
      context.beginPath();
      context.moveTo(mark.from.x, mark.from.y);
      context.lineTo(mark.to.x, mark.to.y);
      context.moveTo(left.x, left.y);
      context.lineTo(mark.to.x, mark.to.y);
      context.lineTo(right.x, right.y);
      context.stroke();
    }
  }
}
