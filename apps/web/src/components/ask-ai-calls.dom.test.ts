// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

/**
 * Ask AI's calls in the browser (useAskAi) go one at a time, across hooks, as server actions did. A fake server stands in
 * for readerDocs.*: an ask reads the reader cookie as it starts and sets one if there's none (readerCookieId), and Ask a
 * person finds a question only under the cookie it's sent with.
 */

const server = vi.hoisted(() => {
  let cookie: string | undefined;
  let next = 0;
  const askers = new Map<string, string>();
  return {
    reset: () => ((cookie = undefined), askers.clear()),
    ask: async () => {
      const had = cookie;
      // The answer takes a moment (the AI): another call can start meanwhile.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const asker = had ?? `reader-${++next}`;
      cookie = asker;
      const id = `question-${askers.size + 1}`;
      askers.set(id, asker);
      return { id, status: "answered" as const, answer: "Yes.", sources: [] };
    },
    escalate: async ({ questionId }: { questionId: string }) => {
      if (askers.get(questionId) !== cookie) {
        throw new Error("There's no such question");
      }
      return { conversation: 1 };
    },
  };
});

vi.mock("@/components/trpc", () => ({
  useTRPCClient: () => ({ readerDocs: { ask: { mutate: server.ask }, escalate: { mutate: server.escalate }, rate: { mutate: vi.fn() } } }),
  widgetCall: () => ({}),
}));

const { useAskAi } = await import("./ask-ai-calls");

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  server.reset();
});

/** The calls, as each of `count` components gets them (the docs assistant and an answer on the same page, say). */
async function hooks(count: number) {
  const got: ReturnType<typeof useAskAi>[] = [];
  const Probe = ({ index }: { index: number }) => ((got[index] = useAskAi()), null);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  await act(async () => root.render(Array.from({ length: count }, (_, index) => h(Probe, { key: index, index }))));
  return got;
}

test("a first-time reader's two questions asked at once (from two parts of the page) are one reader's: both can go to a person", async () => {
  const [first, second] = await hooks(2);
  const [a, b] = (await Promise.all([first!.askDocs("acme", "Can I pay by card?"), second!.askDocs("acme", "And by invoice?")])) as { id: string }[];
  for (const { id } of [a!, b!]) {
    expect(await first!.escalateDocs("acme", id, "e2e-reader@example.com", "")).toEqual({ conversation: 1 });
  }
});
