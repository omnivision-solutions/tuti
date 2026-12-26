// @vitest-environment happy-dom
import { act, createElement as h, useTransition } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import type { InboxMessage } from "./message-item";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({}), errorMessage: String }));

const { SendingMessages, SendingReplies, useSending } = await import("./sending-messages");

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

// Which refresh lands first is a race in the browser: here the page is given its messages while the save is held.
function conversation(last?: InboxMessage) {
  const saving = Promise.withResolvers<void>();
  function Send({ id }: { id: string }) {
    const { show } = useSending();
    const [, startTransition] = useTransition();
    return h("button", {
      onClick: () =>
        startTransition(async () => {
          show({ id, kind: "reply", text: `Reply ${id}` });
          await saving.promise;
        }),
    });
  }
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  // The conversation as a refresh brings it, with these of their messages (their ids).
  const page = (saved: string[]) =>
    act(async () =>
      root.render(
        h(SendingReplies, {
          saved,
          children: h(
            "div",
            null,
            h("ol", null, ...saved.map((id) => h("li", { key: id }, `Reply ${id}`)), h(SendingMessages, { me: { id: "u1", name: "Olive" }, last, wait: null, projectSlug: "acme", number: 1 })),
            h(Send, { id: "a" }),
            h(Send, { id: "b" }),
          ),
        }),
      ),
    );
  const times = (text: string) => [...box.querySelectorAll("ol > li")].filter((li) => li.textContent.includes(text)).length;
  const [first, second] = [0, 1].map((i) => () => act(async () => box.querySelectorAll("button")[i]!.click()));
  return { box, saving, page, times, first: first!, second: second! };
}

test("a refresh asked for before a reply was sent, and answered with it, doesn't show it twice; the next one sent still shows", async () => {
  const { box, saving, page, times, first, second } = conversation();
  await page(["hello"]);
  await first();
  expect(times("Reply a")).toBe(1);
  expect(box.textContent).toContain("Sending…");
  await page(["hello", "a"]);
  expect(times("Reply a")).toBe(1);
  expect(box.textContent).not.toContain("Sending…");
  await second();
  expect(times("Reply b")).toBe(1);
  // Saved: the page's own only (without the second here, so the one on its way is seen to go).
  await act(async () => saving.resolve());
  expect(times("Reply a")).toBe(1);
  expect(times("Reply b")).toBe(0);
});

test("a reply minutes after their last goes on from it, but not past midnight, where the new day starts", async () => {
  for (const [now, joins] of [[new Date(2026, 0, 5, 12, 2), true], [new Date(2026, 0, 5, 0, 2), false]] as const) {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const createdAt = new Date(now.getTime() - 3 * 60_000);
    const { box, page, first } = conversation({ id: "m1", author: "TEAM", authorId: "u1", requestId: null, name: "Olive", status: null, via: null, body: "Hello", note: false, original: null, imported: null, attachments: [], attachmentsDropped: 0, teamText: null, language: null, translationError: null, createdAt });
    await page(["hello"]);
    await first();
    expect(box.querySelector("ol > li:last-child")!.hasAttribute("data-run")).toBe(joins);
    document.body.replaceChildren();
  }
});
