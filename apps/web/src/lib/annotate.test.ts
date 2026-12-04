import { expect, test } from "vitest";

import { fitted, type Mark, pixelate, render, toImage } from "./annotate";

/** A 2000×1000 screenshot (exported at 1920×960), shown at 480×240 from (100, 50): a quarter of the export's size. */
const image = fitted(2000, 1000);
const shown = { left: 100, top: 50, width: 480, height: 240 };
const at = (x: number, y: number) => toImage(shown.left + x, shown.top + y, shown, image);

/** A canvas context that records what's drawn, with image data that's red where blurred so far. */
function recording() {
  const calls: unknown[][] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const context = {
    canvas: image,
    clearRect: record("clearRect"),
    drawImage: record("drawImage"),
    strokeRect: record("strokeRect"),
    beginPath: record("beginPath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    stroke: record("stroke"),
    getImageData: (x: number, y: number, width: number, height: number) => {
      calls.push(["getImageData", x, y, width, height]);
      return { data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData: (_: unknown, x: number, y: number) => void calls.push(["putImageData", x, y]),
  };
  return { context: context as unknown as CanvasRenderingContext2D, calls };
}

test("a box, an arrow and a blur drawn on the shown canvas land at the export's pixels, dragged either way", () => {
  expect(image).toEqual({ width: 1920, height: 960 });
  const marks: Mark[] = [
    // Dragged up and left: the same rectangle.
    { tool: "blur", from: at(100, 50), to: at(10, 20) },
    { tool: "box", from: at(10, 20), to: at(100, 50) },
    { tool: "arrow", from: at(200, 100), to: at(300, 150) },
  ];
  const { context, calls } = recording();
  render(context, {} as CanvasImageSource, marks);
  expect(calls).toContainEqual(["getImageData", 40, 80, 360, 120]);
  expect(calls).toContainEqual(["putImageData", 40, 80]);
  expect(calls).toContainEqual(["strokeRect", 40, 80, 360, 120]);
  expect(calls).toContainEqual(["moveTo", 800, 400]);
  expect(calls).toContainEqual(["lineTo", 1200, 600]);
  // Off the canvas is its edge.
  expect(at(-20, 999)).toEqual({ x: 0, y: 960 });
});

test("undoing the last mark draws the rest only", () => {
  const marks: Mark[] = [
    { tool: "box", from: at(10, 20), to: at(100, 50) },
    { tool: "blur", from: at(10, 20), to: at(100, 50) },
  ];
  const { context, calls } = recording();
  render(context, {} as CanvasImageSource, marks.slice(0, -1));
  // The whole canvas cleared before the image: through a transparent one, the undone blur would still show.
  expect(calls).toEqual([
    ["clearRect", 0, 0, 1920, 960],
    ["drawImage", {}, 0, 0, 1920, 960],
    ["strokeRect", 40, 80, 360, 120],
  ]);
});

test("a blur averages each block within its rectangle and leaves the rest", () => {
  // A 4×2 image: the left 2×2 block black and white, the right red.
  const data = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  pixelate(data, 4, { x: 0, y: 0, width: 2, height: 2 }, 2);
  expect([...data.slice(0, 8)]).toEqual([128, 128, 128, 255, 128, 128, 128, 255]);
  expect([...data.slice(16, 24)]).toEqual([128, 128, 128, 255, 128, 128, 128, 255]);
  expect([...data.slice(8, 12)]).toEqual([255, 0, 0, 255]);
});
