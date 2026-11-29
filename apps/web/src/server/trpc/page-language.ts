import { prisma } from "@tuti/db";
import { isLanguage } from "@tuti/shared";

import { previewReader } from "../auth/portal-readers";
import { portalLanguages } from "../portal-language";
import type { TrpcContext } from "./context";

/**
 * The page's language a call says (PAGE_LANGUAGE_HEADER, the context's `pageLanguage`), checked for the project, as
 * proxy.ts checks a language's address before it says the language: a live one, or one that isn't live yet only for
 * the team's preview (Customize's preview cookie, or a team member signed in to the app). Anything else is no language,
 * so no operation reads a translation that isn't released, or keeps it as a reader's. Every operation's `pageLanguage`
 * comes through here (router.ts).
 */
export async function checkedPageLanguage(ctx: Pick<TrpcContext, "pageLanguage" | "who" | "reader">, projectId: string): Promise<string | undefined> {
  const said = ctx.pageLanguage;
  if (!said || !isLanguage(said)) {
    return undefined;
  }
  const languages = await portalLanguages(projectId);
  if (said === languages.default || languages.live.includes(said)) {
    return said;
  }
  // One the project has, not live yet.
  if (!(await prisma.projectLanguage.count({ where: { projectId, code: said } }))) {
    return undefined;
  }
  if (await previewReader(projectId, ctx.reader.preview)) {
    return said;
  }
  const { who } = ctx;
  const teammate =
    who?.kind === "session" && who.boundTo === "app" && (await prisma.teamMember.count({ where: { projectId, userId: who.userId } })) > 0;
  return teammate ? said : undefined;
}
