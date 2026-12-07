// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const { LeftoverScreenshots, ScreenshotLines } = await import("./screenshot-lines");

/** The poll's answer: the run's done, and the saved text is at `savedAt`. */
const answers = (savedAt: string) => vi.fn(async () => new Response(JSON.stringify({ running: false, savedAt }), { status: 200 }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** An article's lines with a run left over (it ended without placing its screenshots), as the editor opens. */
const open = async (dirty: boolean, keepsUnsaved = false) => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const screenshots = { savedAt: "r1", asked: 1, lines: ["The billing page"], available: true as const, running: null, ran: false, failed: [], estimate: null, credits: false, leftover: true };
  await act(async () => root.render(h(ScreenshotLines, { projectSlug: "acme", poll: "/app/acme/help-center/billing/screenshots", take: vi.fn(), screenshots, canTake: true, dirty, keepsUnsaved })));
  await act(async () => {});
  return root;
};

test("a run's leftover screenshots are asked about once as the editor opens: placed, a form with nothing unsaved reads the page again", async () => {
  const poll = answers("r2");
  vi.stubGlobal("fetch", poll);
  const root = await open(false);
  expect(poll).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  // Not "taking" anything: the run had ended.
  expect(document.body.textContent).not.toContain("Taking");
  await act(async () => root.unmount());
});

test("placed while the form has unsaved changes, it says so instead of reading the page again (which would lose them)", async () => {
  vi.stubGlobal("fetch", answers("r2"));
  const root = await open(true);
  expect(refresh).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("The screenshots are in the saved text.");
  await act(async () => root.unmount());
});

test("nothing placed (every screenshot failed: the saved text as shown), the page is read again for why, saying nothing done", async () => {
  vi.stubGlobal("fetch", answers("r1"));
  const root = await open(false);
  const { toast } = await import("sonner");
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("The screenshots are in the saved text.");
  await act(async () => root.unmount());
});

test("the article editor keeps what's typed through a refresh itself (keepsUnsaved): with changes not saved, it reads the page again", async () => {
  vi.stubGlobal("fetch", answers("r2"));
  const root = await open(true, true);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test("a left-over run's screenshots placed here don't move focus on the next Screenshots section opened (another article, an entry)", async () => {
  vi.stubGlobal("fetch", answers("r2"));
  const placed = await open(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => placed.unmount());
  // The next one opened, with nothing going: focus stays where it is.
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const screenshots = { savedAt: "r9", asked: 1, lines: ["The reports page"], available: true as const, running: null, ran: true, failed: [], estimate: null, credits: false, leftover: false };
  await act(async () => root.render(h(ScreenshotLines, { projectSlug: "acme", poll: "/app/acme/help-center/reports/screenshots", take: vi.fn(), screenshots, canTake: true, dirty: false })));
  expect(document.activeElement).toBe(document.body);
  await act(async () => root.unmount());
});

test("left before the left-over run's answer comes back, it's not acted on: no toast, no refresh on the next page", async () => {
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
  const root = await open(false);
  await act(async () => root.unmount());
  await act(async () => answer(new Response(JSON.stringify({ running: false, savedAt: "r2" }), { status: 200 })));
  const { toast } = await import("sonner");
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

test("where the lines aren't shown (an entry's version in another language), a run's leftover screenshots are placed all the same: the page read again only if they went in", async () => {
  for (const [savedAt, read] of [["r2", 1], ["r1", 0]] as const) {
    refresh.mockClear();
    const poll = answers(savedAt);
    vi.stubGlobal("fetch", poll);
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(h(LeftoverScreenshots, { poll: "/app/acme/changelog/3/screenshots", savedAt: "r1" })));
    await act(async () => {});
    expect(poll).toHaveBeenCalledWith("/app/acme/changelog/3/screenshots");
    expect(refresh).toHaveBeenCalledTimes(read);
    await act(async () => root.unmount());
  }
});
