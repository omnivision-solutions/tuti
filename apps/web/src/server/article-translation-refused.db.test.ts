import { segmentsOf } from "@tuti/content";
import { prisma } from "@tuti/db";
import { languageTranslationsDone, translationSource } from "@tuti/jobs";
import { startModelFake } from "@tuti/testkit";
import { expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { createArticle, publishArticle } from "./operations/docs";
import { updateLanguages } from "./operations/languages";

/** In a file of its own: a refusal leaves the provider room for five minutes, for every page the process translates (when-not-busy.ts). */
test("a provider refusing a request for now (429) is waited out within the run: the page is translated, what was answered meanwhile never asked again", async () => {
  const model = await startModelFake();
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("TUTI_CONFIG", "");
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await prisma.board.deleteMany({ where: { projectId: project.id } });
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(updateLanguages, as, { languages: [{ code: "de" }] });
  // Two requests' worth of text (6,000 characters each at most).
  const source = { title: "Long", description: "", keywords: [], body: `First ${"part ".repeat(1000)}\n\nSecond ${"half ".repeat(1000)}`.trim(), content: null };
  await call(createArticle, as, { title: source.title, body: source.body });
  const { segments } = segmentsOf(translationSource(source).doc);
  const reply = JSON.stringify({ segments: Object.fromEntries(segments.map(({ id, text }) => [id, `[de] ${text}`])) });
  model.reply(reply, undefined, "First part");
  model.fail(429, 0);
  model.fail(429, 0);
  model.reply(reply);
  await call(publishArticle, as, { slug: "long" });
  await languageTranslationsDone();
  const version = await prisma.articleTranslation.findFirstOrThrow({ where: { projectId: project.id } });
  expect(version).toMatchObject({ title: "[de] Long", error: null, tries: 0 });
  expect(version.body).toContain("[de] Second half");
  // Sent side by side, in either order.
  expect(model.requests.map(({ user }) => (user.includes("First part") ? "first" : "second")).sort()).toEqual(["first", "second", "second", "second"]);
  model.done();
  await model.close();
});
