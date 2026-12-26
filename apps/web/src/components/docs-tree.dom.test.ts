// @vitest-environment happy-dom
import { TRPCClientError } from "@trpc/client";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// Each move (articles.reorder through tRPC) answered when the test says so.
const answers: { saved: () => void; refused: (error: Error) => void }[] = [];
const reorder = vi.fn(() => new Promise<object>((resolve, reject) => answers.push({ saved: () => resolve({}), refused: reject })));
const client = { articles: { reorder: { mutate: reorder } } };
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/app/acme/help-center",
}));
// The app's sidebar is the layout's, not the tree's; and nothing is laid out here, so the tree's own width is said.
vi.mock("@/hooks/use-inset-breakpoint", () => ({ useInsetBreakpoint: () => true }));
vi.mock("@/components/ui/sidebar", () => ({ useSidebar: () => ({ setOpenMobile: () => {}, setOpen: () => {}, isMobile: false }) }));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { DocsWorkspace } = await import("./docs-tree");

let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  answers.length = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const render = (titles: string[]) =>
  act(async () =>
    root.render(
      h(DocsWorkspace, {
        projectSlug: "acme",
        tabs: [],
        collections: [{ slug: "start", name: "Start", parent: null, tab: null, icon: null, articles: titles.map((title) => ({ slug: title.toLowerCase(), title, published: true })) }],
        references: [],
        uncollected: [],
        access: { groups: [], within: {}, firstTab: null } as never,
        parents: [],
        deleted: 0,
        portal: "https://acme.example",
        admin: true,
        github: false,
        children: null,
      }),
    ),
  );
const rows = () => [...document.querySelectorAll('[aria-label="Articles in Start"] li a')].map((link) => link.textContent);
const row = (title: string) => [...document.querySelectorAll('[draggable="true"]')].find((each) => each.querySelector("a")?.textContent === title)!;
/** Drags `title`'s row onto the lower half of `onto`'s (happy-dom lays nothing out: every row's box is empty). */
async function drag(title: string, onto: string) {
  for (const [type, target] of [["dragstart", row(title)], ["drop", row(onto)]] as const) {
    target.getBoundingClientRect = () => ({ top: 0, height: 10 }) as DOMRect;
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientY: 9, dataTransfer: { effectAllowed: "", setData: () => {} } });
    await act(async () => target.dispatchEvent(event));
  }
}

const refusal = new TRPCClientError("No such article", { result: { error: { message: "No such article", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } } } });

test("rows dragged one after another are in their new places before they're saved, saved in that order; one refused goes back and says why", async () => {
  await render(["One", "Two", "Three"]);
  await drag("One", "Two");
  expect(rows()).toEqual(["Two", "One", "Three"]);
  // Another while that one saves: shown too, and sent only after it.
  await drag("Two", "Three");
  expect(rows()).toEqual(["One", "Three", "Two"]);
  expect(reorder.mock.calls).toEqual([[{ project: "acme", slug: "one", collection: "start", position: 1 }]]);
  await act(async () => answers[0]!.saved());
  expect(reorder.mock.calls[1]).toEqual([{ project: "acme", slug: "two", collection: "start", position: 2 }]);
  // The page comes in with the first move and an article a teammate added: both are there, and the second still.
  await render(["Two", "One", "Three", "Four"]);
  expect(rows()).toEqual(["One", "Three", "Two", "Four"]);
  await act(async () => answers[1]!.refused(refusal));
  expect(rows()).toEqual(["Two", "One", "Three", "Four"]);
  expect(toast.error).toHaveBeenCalledWith("No such article");
});

test("a move refused while a later one still saves goes back at once; the later one stays as it's being saved", async () => {
  await render(["One", "Two", "Three", "Four"]);
  await drag("One", "Two");
  await drag("Four", "Two");
  expect(rows()).toEqual(["Two", "Four", "One", "Three"]);
  await act(async () => answers[0]!.refused(refusal));
  expect(reorder).toHaveBeenLastCalledWith({ project: "acme", slug: "four", collection: "start", position: 1 });
  expect(rows()).toEqual(["One", "Four", "Two", "Three"]);
  await act(async () => answers[1]!.saved());
});

test("moved to another list from its handle's menu, the handle has the focus again once it's saved, unless they've gone on elsewhere", async () => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as never);
  await render(["One", "Two"]);
  const outside = document.body.appendChild(document.createElement("input"));
  const item = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) => each.textContent === name)!;
  const moveOut = async (title: string) => {
    await act(async () => row(title).querySelector<HTMLElement>(`[aria-label="Move ${title}"]`)!.click());
    await act(async () => item("Move to…").click());
    await act(async () => item("No collection").click());
  };
  await moveOut("One");
  expect(rows()).toEqual(["Two"]);
  await act(async () => answers[0]!.saved());
  expect(document.activeElement?.id).toBe("move-article-one");
  await moveOut("Two");
  outside.focus();
  await act(async () => answers[1]!.saved());
  expect(document.activeElement).toBe(outside);
});
