// @vitest-environment happy-dom
import { expect, test } from "vitest";

import { pastedText } from "./list-typing";

test("a copied list pastes as list lines, numbered from its start, nested items indented, paragraphs kept", () => {
  const html =
    '<meta charset="utf-8"><p><span>Try this:</span></p>\n<ul>\n  <li><p><b>Sign out</b></p></li>\n  <li>Clear the cache<ol start="3"><li>Open Settings</li><li>Pick a plan</li></ol></li>\n</ul><p>Thanks!</p>';
  expect(pastedText(html)).toBe("Try this:\n- Sign out\n- Clear the cache\n   3. Open Settings\n   4. Pick a plan\nThanks!");
});

test("with a list, a code block keeps its lines and a table's cells stay apart", () => {
  expect(pastedText("<ul><li>Run:</li></ul><pre>npm i\nnpm run build</pre><table><tr><td>Plan</td><td>Pro</td></tr></table>")).toBe(
    "- Run:\nnpm i\nnpm run build\nPlan Pro",
  );
});

test("HTML with no list pastes as the browser would", () => {
  expect(pastedText("<p>Hello <b>there</b></p>")).toBeNull();
});
