// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/**
 * The customer's page saying it signs nobody in (WIDGET_IDENTIFY_MESSAGE, token null), in the panel: always signed out on
 * the server, its pages read again unless they've just come without the widget's cookie and no token since.
 */

const signOut = vi.fn(async () => ({}));
const signIn = vi.fn(async (): Promise<object> => ({ person: { id: "u1", token: "t", name: "Sam", named: true, email: null }, refused: null }));
const refresh = vi.fn();
const client = { widgetSession: { signOut: { mutate: signOut }, signIn: { mutate: signIn } } };
const router = { refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/portal-base", () => ({ usePortalHref: () => (path: string) => path }));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => client, alone: {}, widgetCall: () => ({ context: {} }), errorMessage: String }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let hook: typeof import("./widget-feedback").useWidgetSignIn;
let locked: typeof import("./widget-locked").WidgetLocked;
let got: ReturnType<typeof hook>;
beforeEach(async () => {
  // A panel's page just loaded.
  vi.resetModules();
  vi.clearAllMocks();
  vi.spyOn(performance, "now").mockReturnValue(900);
  ({ useWidgetSignIn: hook } = await import("./widget-feedback"));
  ({ WidgetLocked: locked } = await import("./widget-locked"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const nobody = { token: null };
const says = (data: object) => act(async () => void window.dispatchEvent(new MessageEvent("message", { source: window, data: { type: "tuti:identify", ...data } })));
const done = () => ({ signedOut: signOut.mock.calls.length, readAgain: refresh.mock.calls.length });
const show = (part: () => React.ReactNode) => act(async () => root.render(h(part)));
/** The panel, its page read with the widget's cookie or without. */
async function panel(cookie: "came" | "none", part: () => React.ReactNode = () => ((got = hook("acme")), null)) {
  root = createRoot(document.body.appendChild(document.createElement("main")));
  document.querySelector("main")!.toggleAttribute("data-no-sign-in", cookie === "none");
  await show(part);
}

test("a panel that just came without the widget's cookie, told nobody's signed in, clears the cookie (another tab may have set one) without reading its pages again", async () => {
  await panel("none");
  expect(got.known).toBe(false);
  // A page that signs people in asks its app first.
  await says({ asking: true });
  // Each of its parts that asks is told, one after another (an update's reactions and its comments).
  await act(async () => {
    for (let part = 0; part < 2; part++) window.dispatchEvent(new MessageEvent("message", { source: window, data: { type: "tuti:identify", ...nobody } }));
  });
  expect(got).toMatchObject({ known: true, nobody: true, signedIn: null, pending: false, signingOut: false });
  expect(signOut).toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

test.each([
  ["its page came with the cookie", () => panel("came"), 0],
  ["someone was signed in here since", () => panel("none").then(() => says({ token: "sso" })), 1],
  ["a locked part, there alone, traded a token since, its answer lost", async () => {
    signIn.mockRejectedValueOnce(new Error("lost"));
    await panel("none", locked);
    await says({ token: "sso" });
    await show(() => ((got = hook("acme")), null));
  }, 0],
  ["it's asked again (back on Home, whose reading that is)", async () => {
    await panel("none");
    await says(nobody);
    signOut.mockClear();
  }, 0],
  ["a page read as someone, signed in by another tab, was opened while the cookie was being cleared", async () => {
    await panel("none");
    signOut.mockImplementationOnce(async () => (document.querySelector("main")!.removeAttribute("data-no-sign-in"), {}));
  }, 0],
  ["its page loaded a while ago", async () => {
    await panel("none");
    vi.mocked(performance.now).mockReturnValue(11_000);
  }, 0],
])("signed out, its pages are read again when %s", async (_, before, readBefore) => {
  await before();
  expect(done()).toEqual({ signedOut: 0, readAgain: readBefore });
  await says(nobody);
  expect(done()).toEqual({ signedOut: 1, readAgain: readBefore + 1 });
  expect(got).toMatchObject({ known: true, signedIn: null });
});
