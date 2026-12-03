import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { type CommentView, CommentList } from "./comments";

const comment = (id: string, day: number, pinned?: boolean): CommentView => ({
  id,
  body: id,
  content: null,
  createdAt: new Date(Date.UTC(2026, 0, day)),
  author: { name: id, image: null },
  pinned,
});

test("on the portal (no team's pins), the pinned comment comes first, labelled Pinned in the page's language, whatever its date", () => {
  const html = renderToStaticMarkup(
    createElement(CommentList, { portal: true, language: "de", comments: [comment("Older", 1), comment("Newer", 2, true)] }),
  );
  expect(html.indexOf("Newer")).toBeLessThan(html.indexOf("Older"));
  expect(html.match(/Angepinnt/g)).toHaveLength(1);
});
