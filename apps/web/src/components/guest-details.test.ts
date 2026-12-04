import { expect, test } from "vitest";

import { guestEmailTaken } from "./guest-details";

/** The vote's dialog closes as it votes: an email the server would refuse is caught before, by its own rule. */
test("a guest's email is checked by the server's rule before the vote's dialog closes; none at all is fine", () => {
  for (const email of ["sam@mail.x", "a..b@example.com", "sam@localhost"]) {
    expect(guestEmailTaken({ email })).toBe(false);
  }
  expect(guestEmailTaken({ email: "e2e-sam@example.com" })).toBe(true);
  expect(guestEmailTaken({})).toBe(true);
});
