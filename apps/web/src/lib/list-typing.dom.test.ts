// @vitest-environment happy-dom
import { expect, test } from "vitest";

import type { KeyboardEvent } from "react";

import { listKeyDown, pastedText } from "./list-typing";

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

test("a pasted numbered list keeps the numbers written; an item with no words of its own loses its marker", () => {
  expect(pastedText('<ol><li value="3">Open Reports</li><li>Pick Export</li></ol>')).toBe("3. Open Reports\n4. Pick Export");
  expect(pastedText("<ul><li></li><li>b</li></ul><p>Thanks</p>")).toBe("- b\nThanks");
  expect(pastedText("<ul><li><ul><li>x</li></ul></li></ul>")).toBe("- x");
});

test("Enter continues a list only as a plain Enter in a box that can be typed in", () => {
  const press = (keys: { shiftKey?: boolean; keyCode?: number; isComposing?: boolean }, readOnly = false) => {
    const box = document.body.appendChild(document.createElement("textarea"));
    box.value = "- a";
    box.readOnly = readOnly;
    box.setSelectionRange(3, 3);
    let prevented = false;
    const event = { key: "Enter", code: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, keyCode: 13, ...keys };
    listKeyDown({ ...event, nativeEvent: { isComposing: keys.isComposing ?? false }, defaultPrevented: false, currentTarget: box, preventDefault: () => (prevented = true) } as unknown as KeyboardEvent<HTMLTextAreaElement>);
    box.remove();
    return { value: box.value, prevented };
  };
  expect(press({}).prevented).toBe(true);
  // Shift+Enter, an input method's Enter (Safari's comes as keyCode 229), a read-only box: the browser's own.
  for (const [keys, readOnly] of [[{ shiftKey: true }], [{ keyCode: 229 }], [{ isComposing: true }], [{}, true]] as const) {
    expect(press(keys, readOnly)).toEqual({ value: "- a", prevented: false });
  }
});

test("HTML with no list pastes as the browser would", () => {
  expect(pastedText("<p>Hello <b>there</b></p>")).toBeNull();
});
