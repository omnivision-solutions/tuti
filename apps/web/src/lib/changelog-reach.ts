import type { ChangelogReach } from "@tuti/jobs";
import type { Language } from "@tuti/shared/languages";
import { MESSAGES } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";

/**
 * Where a subscription stands, as the sender sees it (changelogReach): the one sentence every state of this page says,
 * so it never promises what isn't sent; in `language` (the portal page's).
 */
export function reachSentence(reach: ChangelogReach, name: string, email: string, language: Language = "en"): string {
  const t = createTranslator({ locale: language, messages: MESSAGES[language], namespace: "changelog.reach" });
  return t(reach === "opted-out" ? "optedOut" : reach, { name, email });
}
