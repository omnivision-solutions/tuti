import { expect, test } from "vitest";

import { widgetSourceHref } from "./widget-docs";

test("an answer's source opens in the widget's Help center: an article, and an API reference's operation", () => {
  expect(widgetSourceHref("inviting-your-team")).toBe("/widget?tab=docs&article=inviting-your-team");
  expect(widgetSourceHref("reference/create-a-post")).toBe("/widget?tab=docs&article=reference%2Fcreate-a-post");
});
