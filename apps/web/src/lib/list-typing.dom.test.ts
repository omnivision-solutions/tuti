// @vitest-environment happy-dom
import { expect, test } from "vitest";

import type { ClipboardEvent, KeyboardEvent } from "react";

import { listKeyDown, listPaste, pastedText } from "./list-typing";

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
  expect(pastedText("<ol reversed><li>a</li><li>b</li><li>c</li></ol>")).toBe("3. a\n2. b\n1. c");
  expect(pastedText('<ol start="2"><li value="x">a</li><li>b</li></ol>')).toBe("2. a\n3. b");
  expect(pastedText("<ul><li></li><li>b</li></ul><p>Thanks</p>")).toBe("- b\nThanks");
  expect(pastedText("<ul><li>a</li><li><br></li><li>b</li></ul>")).toBe("- a\n- b");
  expect(pastedText("<ul><li><ul><li>x</li></ul></li></ul>")).toBe("- x");
});

test("Enter continues a list only as a plain Enter in a box that can be typed in; a read-only box keeps its text", () => {
  type Keys = { key?: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; keyCode?: number; isComposing?: boolean; paste?: boolean };
  const press = (keys: Keys, readOnly = false, value = "- a", selection: [number, number] = [value.length, value.length], twice = false) => {
    const box = document.body.appendChild(document.createElement("textarea"));
    box.value = value;
    box.readOnly = readOnly;
    box.setSelectionRange(...selection);
    let prevented = false;
    const event = { key: "Enter", code: "Enter", shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, keyCode: 13, ...keys };
    const common = { defaultPrevented: false, currentTarget: box, preventDefault: () => (prevented = true) };
    for (let time = twice ? 2 : 1; time > 0; time--) {
      if (keys.paste) {
        listPaste({ ...common, clipboardData: { getData: (type: string) => (type === "text/html" ? "<ul><li>b</li><li>c</li></ul>" : "") } } as unknown as ClipboardEvent<HTMLTextAreaElement>);
      } else {
        listKeyDown({ ...event, ...common, nativeEvent: { isComposing: keys.isComposing ?? false } } as unknown as KeyboardEvent<HTMLTextAreaElement>);
      }
    }
    box.remove();
    return { value: box.value, prevented, selection: [box.selectionStart, box.selectionEnd] };
  };
  const toggle = { key: "&", code: "Digit7", shiftKey: true, ctrlKey: true };
  expect(press({}).prevented).toBe(true);
  // With a caret, the caret stays at the line's end, to type on.
  expect(press(toggle)).toEqual({ value: "1. a", prevented: true, selection: [4, 4] });
  expect(press(toggle, false, "")).toEqual({ value: "1. ", prevented: true, selection: [3, 3] });
  // The toggled lines stay selected: the keys again make them plain again.
  expect(press(toggle, false, "a\nb\nc", [0, 5]).value).toBe("1. a\n2. b\n3. c");
  expect(press(toggle, false, "a\nb\nc", [0, 5], true).value).toBe("a\nb\nc");
  expect(press({ paste: true })).toMatchObject({ value: "- a\n- b\n- c", prevented: true });
  // Shift+Enter, ⌘/Ctrl/Alt+Enter (the box's own, or nothing while a file uploads), an input method's Enter (Safari's comes as keyCode 229), Ctrl+Alt+Shift+7, and anything in a read-only
  // box (a reply being sent): the browser's own.
  const own = [[{ shiftKey: true }], [{ ctrlKey: true }], [{ metaKey: true }], [{ altKey: true }], [{ keyCode: 229 }], [{ isComposing: true }], [{ ...toggle, altKey: true }], [{}, true], [toggle, true], [{ paste: true }, true]] as const;
  for (const [keys, readOnly] of own) {
    expect(press(keys, readOnly)).toMatchObject({ value: "- a", prevented: false });
  }
});

test("HTML with no list pastes as the browser would", () => {
  expect(pastedText("<p>Hello <b>there</b></p>")).toBeNull();
});
