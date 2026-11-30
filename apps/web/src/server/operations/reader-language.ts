import { prisma } from "@tuti/db";
import { cookies } from "next/headers";
import { z } from "zod";

import { portalUrl } from "@/lib/hosts";
import { LANGUAGE_COOKIE, readerLanguage } from "@/lib/reader-language";

import { changelogAt } from "../changelog-subscription";
import { pathIn } from "../docs-queries";
import { portalLanguages } from "../portal-language";
import { sessionIn } from "../session";
import { defineOperation, OperationError } from "./define";

/**
 * The portal's header's switcher (docs/plan.md, Languages): the reader reads the portal in `code`, one of its live languages
 * or its default, on the portal the request came to. Kept in this browser (a cookie, as long as the reader's id is), and
 * on the reader if they're signed in, so their other devices and emails follow. Anyone may, signed in or not: a private
 * portal's sign-in page has the switcher too (`access: "public"`). With the page it's chosen on (`from`, `path`: the
 * portal's path without a prefix), `path` is the same page in `code`: an article's at its slug there (pathIn).
 */
export const chooseReaderLanguage = defineOperation({
  name: "readerLanguage.choose",
  title: "Read the portal in a language",
  summary: "Read the portal the request came to in one of its languages, in this browser and for the signed-in reader.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  errors: [404],
  input: z.object({ code: z.string().max(35), at: z.object({ from: z.string().max(35), path: z.string().max(2048) }).optional() }),
  output: z.object({ path: z.string().nullable() }),
  run: async ({ projectId }, { code: language, at }) => {
    const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, slug: true, language: true } }) : null;
    if (!project) {
      throw new OperationError(404, "not_found", "Project not found");
    }
    if (readerLanguage(await portalLanguages(project.id), [language]) !== language) {
      throw new OperationError(400, "not_offered", "This portal isn't in that language");
    }
    (await cookies()).set(LANGUAGE_COOKIE, language, {
      httpOnly: true,
      sameSite: "lax",
      secure: portalUrl(project.slug).startsWith("https:"),
      maxAge: 60 * 60 * 24 * 365,
      path: "/",
    });
    const session = await sessionIn(project.id);
    if (session) {
      await prisma.user.update({ where: { id: session.user.id }, data: { language } });
      // Their changelog emails follow (docs/plan.md L16), at the address the project's emails go to (their sign-on's, on an
      // SSO portal), only where it's proven theirs: an address they only typed can't move someone else's subscription. The
      // default language is null, as on a subscription made on its pages.
      const [{ default: fallback }, emails] = await Promise.all([portalLanguages(project.id), changelogAt(project.id, session.user.id)]);
      if (emails.email && emails.proven) {
        await prisma.changelogSubscriber.updateMany({ where: { projectId: project.id, email: emails.email }, data: { language: language === fallback ? null : language } });
      }
    }
    // Only a path built here (an article's at its slug there): any other page is the same one there, which the switcher has.
    const path = at && (await pathIn(project.slug, at.path, at.from, language, project.language));
    return { path: path || null };
  },
});
