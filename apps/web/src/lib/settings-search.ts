import type { SearchSetting, SettingsGroup } from "@/lib/settings-pages";

/** Lower case, accents and punctuation gone, words one space apart: "Café & SMTP" is "cafe smtp". */
const words = (text: string) =>
  ` ${text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}`;

/**
 * Settings' menu, cut to what `query` finds (the menu's search): pages whose group, name, settings or words have a word
 * starting with it ("smtp", "custom dom"), each with the settings that matched (shown under it); groups with none go.
 * No query: none (the menu shows as it is).
 */
export function searchSettings(groups: SettingsGroup[], query: string): { title: string; pages: { title: string; href: string; settings: SearchSetting[] }[] }[] {
  const q = words(query);
  if (q === " ") return [];
  const has = (text: string) => words(text).includes(q);
  return groups
    .map((group) => ({
      title: group.title,
      pages: group.pages.flatMap((page) => {
        const settings = page.settings.filter((setting) => has(setting.name));
        const found = has(group.title) || has(page.title) || settings.length > 0 || page.words.some(has);
        return found ? [{ title: page.title, href: page.href, settings }] : [];
      }),
    }))
    .filter((group) => group.pages.length > 0);
}
