// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import type { VersionState } from "@/lib/changelog-versions";

import { ArticleLanguageRow, DefaultLanguageLine } from "./article-language-row";

afterEach(() => document.body.replaceChildren());

const language = (code: string, name: string, state: VersionState) => ({ code, name, state, href: `/app/acme/help-center/billing?language=${code}` });
const english = { code: "en", name: "English", state: "default" as const, href: "/app/acme/help-center/billing" };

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

test("the picker offers Manage languages… to owners and admins only, linking to Settings → Languages", async () => {
  const items = async (manage: boolean, languages = [english, language("de", "Deutsch", "current")]) => {
    const box = document.createElement("div");
    document.body.append(box);
    const root = createRoot(box);
    await act(async () => root.render(h(ArticleLanguageRow, { languages, current: "de", manage, children: null })));
    await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Language: Deutsch"]')!.click());
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => [item.textContent, item.getAttribute("href") ?? item.querySelector("a")?.getAttribute("href") ?? null]);
    await act(async () => root.unmount());
    document.body.replaceChildren();
    return found;
  };
  expect((await items(true)).find(([text]) => text === "Manage languages…")).toEqual(["Manage languages…", "/app/acme/settings/languages"]);
  // A project whose address is help-center itself.
  const own = [{ ...english, href: "/app/help-center/help-center/billing" }, { ...language("de", "Deutsch", "current"), href: "/app/help-center/help-center/billing?language=de" }];
  expect((await items(true, own)).find(([text]) => text === "Manage languages…")).toEqual(["Manage languages…", "/app/help-center/settings/languages"]);
  const member = await items(false);
  expect(member.map(([text]) => text)).toContain("EnglishDefault");
  expect(member.map(([text]) => text)).not.toContain("Manage languages…");
});
