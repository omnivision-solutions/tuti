// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const mutate = vi.fn<(input: Record<string, unknown>) => Promise<object>>(async () => ({}));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
// branding.update, as the app's tRPC client sends it.
vi.mock("@/components/trpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/trpc")>()),
  useTRPCClient: () => ({ branding: { update: { mutate } } }),
}));

const { BrandingSettings, PoweredBySettings } = await import("./branding-settings");
const { usePreviewPage } = await import("./customize-shell");

afterEach(() => {
  document.body.replaceChildren();
  mutate.mockReset();
  mutate.mockImplementation(async () => ({}));
});

function Pane({ children }: { children: ReactNode }) {
  const { provider } = usePreviewPage("Branding");
  return provider(children);
}

/**
 * Branding's form with a licensed project's "Powered by tuti" (where plans aren't sold), `poweredBy` as the page last
 * read it: rendered again after a save, as the page's refresh does.
 */
async function branding(root: Root, poweredBy: boolean) {
  await act(async () =>
    root.render(
      h(
        Pane,
        null,
        h(
          BrandingSettings,
          {
            projectSlug: "acme",
            logo: null,
            logoDark: null,
            favicon: null,
            color: "#16a34a",
            defaultColor: "#16a34a",
            colorScheme: "system",
            themeSwitch: false,
            logoText: "",
            logoLink: null,
            fonts: { heading: null, body: null },
          },
          h(PoweredBySettings, { projectSlug: "acme", poweredBy, licensedUntil: new Date("2027-01-01T00:00:00Z"), buyLicenseUrl: "https://tuti.example/app/license" }),
        ),
      ),
    ),
  );
}

const mount = () => {
  const box = document.createElement("div");
  document.body.append(box);
  return { box, root: createRoot(box) };
};
const submit = (box: HTMLElement) => act(async () => box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const toggle = (box: HTMLElement) => act(async () => box.querySelector<HTMLInputElement>('[role="switch"][aria-describedby]')!.click());
const badge = (box: HTMLElement) => box.querySelector<HTMLInputElement>('[role="switch"][aria-describedby]')!;
const field = (box: HTMLElement) => box.querySelector<HTMLInputElement>('input[name="poweredBy"]')!;

test("a page opened before the badge was hidden elsewhere saves its other changes without the badge, then shows it hidden", async () => {
  const { box, root } = mount();
  await branding(root, true);
  box.querySelector<HTMLInputElement>("#logo-text")!.value = "Acme";
  await submit(box);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(mutate.mock.calls[0]![0]).not.toHaveProperty("poweredBy");
  // The refresh says it's hidden (another tab saved that): the switch follows, with nothing to save.
  await branding(root, false);
  expect(badge(box).checked).toBe(false);
  expect(field(box).value).toBe("");
});

test("switched again while its save runs, the new pick stays and is still to save once the save lands", async () => {
  const { box, root } = mount();
  await branding(root, false);
  await toggle(box);
  expect(field(box).value).toBe("on");
  let land!: () => void;
  mutate.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({}))));
  await submit(box);
  expect(mutate.mock.calls[0]![0]).toMatchObject({ poweredBy: true });
  await toggle(box);
  await act(async () => land());
  // The page now says it's shown; what's picked is hidden, and still a change.
  await branding(root, true);
  expect(field(box).dataset.saved).toBe("on");
  expect(badge(box).checked).toBe(false);
  expect(field(box).value).toBe("off");
  // Switched back to what's saved: nothing left to save.
  await toggle(box);
  expect(field(box).value).toBe("");
});
