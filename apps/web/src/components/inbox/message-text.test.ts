import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { MessageText } from "./message-text";

const render = (text: string) => renderToStaticMarkup(createElement(MessageText, { text, ugc: true }));

test("bullet lines are a bulleted list, numbered ones a numbered list from their first number, links kept in both", () => {
  expect(render("- a\n- https://a.io/x")).toMatch(/^<ul class="[^"]*"><li>a<\/li><li><a href="https:\/\/a.io\/x" [^>]*>https:\/\/a.io\/x<\/a><\/li><\/ul>$/);
  expect(render("1. a\n2. b")).toMatch(/^<ol class="[^"]*"><li>a<\/li><li>b<\/li><\/ol>$/);
  expect(render("2. a\n3. b")).toMatch(/^<ol start="2" /);
});
