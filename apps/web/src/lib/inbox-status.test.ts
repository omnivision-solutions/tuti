import { expect, test } from "vitest";

import { inboxStatus } from "./inbox-status";

test("Inbox › General's status says each way people can write in now, or what would let them", () => {
  const status = (messages: boolean, email: boolean, messagesOn: boolean, serverEmail = true) => inboxStatus({ messages, email, messagesOn, serverEmail });
  expect(status(true, true, true)).toBe("People write to your team from the widget and by email.");
  expect(status(true, false, true)).toBe("People write to your team from the widget.");
  // Messages hidden on Widget: email alone, or nothing, and why.
  expect(status(false, true, true)).toBe("People write to your team by email.");
  expect(status(false, false, true)).toBe("Nobody can write in yet: Messages is hidden in the widget.");
  // Messages off: email alone, or what turns a way in on (email only where the server takes it).
  expect(status(false, true, false)).toBe("People write to your team by email.");
  expect(status(false, false, false)).toBe("Nobody can write in yet: turn on Messages or forward your support email.");
  expect(status(false, false, false, false)).toBe("Nobody can write in yet: turn on Messages.");
});
