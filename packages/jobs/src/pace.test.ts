import { expect, test } from "vitest";

import { pacer } from "./pace";

test("turns come one every 1/rate seconds however many ask at once, and at once after a quiet spell", async () => {
  let now = 5_000;
  const waited: number[] = [];
  const turn = pacer(
    () => 10,
    () => now,
    async (ms) => void waited.push(ms),
  );
  // Three ask together: the first goes now, the others a tenth of a second apart.
  await Promise.all([turn(), turn(), turn()]);
  expect(waited).toEqual([100, 200]);
  // Long after the last turn: no wait, and no saved-up burst either.
  now += 60_000;
  await Promise.all([turn(), turn()]);
  expect(waited).toEqual([100, 200, 100]);
});
