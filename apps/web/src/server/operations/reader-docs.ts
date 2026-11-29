import { prisma } from "@tuti/db";
import { isLanguage } from "@tuti/shared";
import { headers } from "next/headers";
import { z } from "zod";

import { languagePrefix } from "@/lib/language-addresses";

import { readerCookieId, readerId } from "../docs-asker";
import { canActIn } from "../membership";
import { currentReader } from "../portal-access";
import { widgetPersonOf } from "../widget-person";
import { type Context, defineOperation, OperationError } from "./define";
import { answerOutput, answerQuestion, askFields, rateAnswer } from "./docs-ask";
import { escalateFields, escalateQuestion } from "./docs-escalate";

/**
 * "Ask AI" on the portal (its search box's assistant, /docs?q=) and in the widget, for anyone who may read the portal,
 * signed in or not: an answer from the articles they may read, a thumbs up or down on it, and "Ask a person" after one
 * that didn't help. The asker is the signed-in user, else an anonymous reader known by a random id in a first-party
 * cookie (readerId). Internal: the public API's are docs.ask and docs.escalate, which a key asks as itself.
 */

const from = z.enum(["portal", "widget"]).default("portal");

/** A key asks as itself, through docs.ask and docs.escalate: these are people's, on the portal and in the widget. */
function peopleOnly({ actor }: Context) {
  if (actor.kind === "apiKey") {
    throw new OperationError(403, "people_only", "Keys ask through docs.ask and docs.escalate");
  }
}

const slugOf = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;

/**
 * Who's asking (readerId's rule): someone signed in on the portal or in the app, by their account (the router's caller);
 * the widget's person as the panel's questions have them, which it asks with its cookies, not their token (readerId: the
 * portal's session if there's one, else the reader's cookie), so asking and Ask a person find the same asker; and someone
 * signed out by the reader's cookie.
 */
async function askerOf({ actor, projectId }: Context, widget: boolean) {
  if (actor.kind === "user" && !actor.viaWidget) {
    return actor.userId;
  }
  const slug = await slugOf(projectId);
  return actor.kind === "user" ? readerId(projectId, slug, widget) : readerCookieId(slug, widget);
}

/** The page's language (its call says so, checked by the router: a live one, or the team's preview), with its address's prefix. */
const pageLanguageOf = ({ pageLanguage }: Context) => (pageLanguage && isLanguage(pageLanguage) ? { code: pageLanguage, prefix: languagePrefix(pageLanguage) } : null);

export const askReaderDocs = defineOperation({
  name: "readerDocs.ask",
  title: "Ask AI",
  summary: "Ask the docs a question, as the portal's or the widget's reader: an answer from the articles they may read, or “I don't know”.",
  // A POST: it spends the project's credits.
  method: "POST",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404, 429, 503],
  input: askFields.extend({ from }),
  output: answerOutput,
  run: async (context, { q, followUpTo, from }) => {
    peopleOnly(context);
    return answerQuestion(
      context.projectId,
      await askerOf(context, from === "widget"),
      q,
      from === "widget" ? "WIDGET" : "PORTAL",
      await currentReader(context.projectId),
      // In the page's language (docs/plan.md L10): at another language's address, its translations, its pages.
      { followUpTo, language: pageLanguageOf(context) },
    );
  },
});

export const rateReaderDocs = defineOperation({
  name: "readerDocs.rate",
  title: "Rate an AI answer",
  summary: "Thumbs up or down on an AI answer. Rating again replaces it.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  errors: [404],
  input: z.object({ questionId: z.string().max(100), helpful: z.boolean() }),
  output: z.object({}),
  run: async (context, { questionId, helpful }) => {
    peopleOnly(context);
    await rateAnswer(context.projectId, questionId, helpful);
    return {};
  },
});

export const escalateReaderDocs = defineOperation({
  name: "readerDocs.escalate",
  title: "Ask a person",
  summary:
    "\"Ask a person\" after an AI answer that didn't help: a conversation in the support inbox with whoever's here (the widget's person, the portal's signed-in reader, a visitor), or, signed out, a new visitor with the address typed (their token comes back).",
  method: "POST",
  internal: true,
  scope: "write",
  access: "reader",
  errors: [404, 409, 429],
  input: escalateFields.extend({ from }),
  output: z.object({ conversation: z.number().int(), visitor: z.string().optional() }),
  run: async (context, { from, ...input }) => {
    peopleOnly(context);
    // A widget token that doesn't check out is nobody, not a new visitor.
    if (context.actor.kind === "visitor" && context.actor.staleWidget) {
      throw new OperationError(403, "forbidden", "Sign in again to ask a person");
    }
    const askerId = await askerOf(context, from === "widget");
    // Signed in on the portal by someone who can't act in the project (another project's single sign-on user): as
    // before, their question goes as a new visitor's, with the address they typed.
    const { actor } = context;
    const person = actor.kind === "user" && !actor.viaWidget && !(await canActIn(actor.userId, context.projectId)) ? null : await widgetPersonOf(context);
    const escalated = await escalateQuestion(context.projectId, askerId, input, await headers(), { person });
    return { conversation: escalated.conversation, ...(escalated.visitor && { visitor: escalated.visitor }) };
  },
});
