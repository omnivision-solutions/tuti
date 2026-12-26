import { prisma } from "@tuti/db";
import { DEFAULT_TRANSLATION_MODEL } from "@tuti/shared";
import { startModelFake } from "@tuti/testkit";
import { expect, test, vi } from "vitest";

import { translateMessage } from "./conversation-translation";
import { whenNotBusy } from "./when-not-busy";

/** In a file of its own: what a model takes is known to the whole process (when-not-busy.ts). */
test("a customer's message whose translation the provider refuses for now makes the pages being translated by that model leave it room, and is translated by its next try", async () => {
  const model = await startModelFake();
  for (const [name, value] of Object.entries({ ...model.env, TUTI_CONFIG: "", JOBS_DRIVER: "inline" })) {
    vi.stubEnv(name, value);
  }
  const project = await prisma.project.create({ data: { name: "Acme", slug: "e2e-refused", translateConversations: true, teamLanguage: "en" } });
  const conversation = await prisma.conversation.create({ data: { projectId: project.id, number: 1, origin: "WIDGET", subject: "Hallo", email: "e2e-kim@example.com", language: "de" } });
  const { id: messageId } = await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: conversation.id, author: "USER", channel: "WIDGET", body: "Danke" } });

  // Four pages' requests under way, and more in line (which look for room by the clock).
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pages: (() => void)[] = [];
  const answers = Array.from({ length: 6 }, () => whenNotBusy(DEFAULT_TRANSLATION_MODEL, Date.now() + 60_000, () => new Promise<string>((resolve) => pages.push(() => resolve("fine")))));
  expect(pages).toHaveLength(4);

  const log = { info: () => {}, warn: () => {} };
  model.fail(429);
  model.fail(429);
  await expect(translateMessage({ messageId }, log, { lastTry: false })).rejects.toThrow("didn't answer");
  // Nothing on the message for the team to see: it's as written till its next try.
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ teamText: null, translationError: null });
  model.reply(JSON.stringify({ segments: { 1: "Thank you" } }));
  // Two ended, and none took their place.
  pages.slice(0, 2).forEach((end) => end());
  await vi.advanceTimersByTimeAsync(3_000);
  expect(pages).toHaveLength(4);
  await translateMessage({ messageId }, log, { lastTry: false });
  expect(await prisma.conversationMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ teamText: "Thank you" });
  // The pages go on in the room that's left.
  pages.slice(2).forEach((end) => end());
  await vi.advanceTimersByTimeAsync(3_000);
  expect(pages).toHaveLength(6);
  pages.slice(4).forEach((end) => end());
  await Promise.all(answers);
  vi.useRealTimers();
  await model.close();
});
