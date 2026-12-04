import { expect, test } from "vitest";

import { guestTokenFor, readGuestToken } from "./widget-guest-token";

test("a guest token is made once and kept; one another tab kept while it was being made stays, and the one made here goes unused", async () => {
  let minted = 0;
  const mint = async () => `made-${++minted}`;
  expect(await guestTokenFor("acme", mint)).toBe("made-1");
  // Kept: never made again.
  expect(await guestTokenFor("acme", mint)).toBe("made-1");
  expect(minted).toBe(1);

  // Two tabs at once, nothing kept yet: the one that keeps its token first wins, the other takes it.
  const [first, second] = await Promise.all([guestTokenFor("globex", mint), guestTokenFor("globex", mint)]);
  expect(second).toBe(first);
  expect(readGuestToken("globex")).toBe(first);

  // None made (guests off, the network): none kept, and the next try makes one.
  expect(await guestTokenFor("initech", async () => null)).toBeNull();
  expect(readGuestToken("initech")).toBeNull();
  expect(await guestTokenFor("initech", mint)).toBe(`made-${minted}`);
});
