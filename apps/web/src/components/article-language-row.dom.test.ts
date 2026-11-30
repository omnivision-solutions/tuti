// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import type { VersionState } from "@/lib/changelog-versions";

import { DefaultLanguageLine } from "./article-language-row";

afterEach(() => document.body.replaceChildren());

const language = (code: string, name: string, state: VersionState) => ({ code, name, state, href: `/app/acme/docs/billing?language=${code}` });
const english = { code: "en", name: "English", state: "default" as const, href: "/app/acme/docs/billing" };

async function line(...others: ReturnType<typeof language>[]) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(h(DefaultLanguageLine, { languages: [english, ...others] })));
  const text = box.textContent;
  await act(async () => root.unmount());
  return text;
}

test("the default language's line counts its other languages by where they stand, one other by its name", async () => {
  expect(await line(language("de", "Deutsch", "current"))).toBe("Default language·Deutsch up to date");
  expect(await line(language("de", "Deutsch", "unwritten"))).toBe("Default language·Deutsch not written yet");
  expect(
    await line(
      language("de", "Deutsch", "current"),
      language("fr", "Français", "current"),
      language("it", "Italiano", "written"),
      language("pl", "Polski", "translating"),
      language("es", "Español", "behind"),
      language("pt", "Português", "setting"),
    ),
  ).toBe("Default language·2 up to date·1 edited by hand·1 translating·2 behind");
});

test("the default language's line is a button that opens it in full: cut short on a phone, its counts are a tap away", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(h(DefaultLanguageLine, { languages: [english, language("de", "Deutsch", "current"), language("it", "Italiano", "written")] })));
  const line = box.querySelector("button")!;
  expect([line.type, line.textContent]).toEqual(["button", "Default language·1 up to date·1 edited by hand"]);
  await act(async () => line.click());
  expect(document.querySelector('[data-slot="popover-content"]')!.textContent).toBe("Default language1 up to date1 edited by hand");
  await act(async () => root.unmount());
});
