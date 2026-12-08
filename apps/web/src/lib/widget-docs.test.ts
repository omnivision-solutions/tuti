import { expect, test } from "vitest";

import { docsBack, widgetSourceHref } from "./widget-docs";

test("an answer's source opens in the widget's Help center: an article, and an API reference's operation", () => {
  expect(widgetSourceHref("inviting-your-team")).toBe("/widget?tab=docs&article=inviting-your-team");
  expect(widgetSourceHref("reference/create-a-post")).toBe("/widget?tab=docs&article=reference%2Fcreate-a-post");
});

test("an article's way back to where it was opened from is only Home or a conversation, never an address from the URL", () => {
  expect(widgetSourceHref("billing", { from: "messages", conversation: 12 })).toBe("/widget?tab=docs&article=billing&from=messages&conversation=12");
  expect(docsBack("home", undefined)).toEqual({ href: "/widget", label: "home" });
  expect(docsBack("messages", "12")).toEqual({ href: "/widget?tab=messages&conversation=12", label: "messages" });
  expect(docsBack("messages", "https://evil.example")).toEqual({ href: "/widget?tab=messages", label: "messages" });
  expect(docsBack("https://evil.example", "12")).toBeNull();
  expect(docsBack(["home"], undefined)).toBeNull();
});
