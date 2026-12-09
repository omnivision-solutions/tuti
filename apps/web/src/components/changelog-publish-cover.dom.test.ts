// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { TRPCClientError } from "@trpc/client";
import { afterEach, expect, test, vi } from "vitest";

// The Publish dialog's Generate: images.generate (as the featured image's Generate), then changelog.publishWithCover.
const generated = vi.fn();
const published = vi.fn(async () => ({}));
vi.mock("@/components/trpc", async (original) => ({
  ...(await original<object>()),
  useTRPCClient: () => ({ images: { generate: { mutate: generated } }, changelog: { publishWithCover: { mutate: published } } }),
}));
// The page read again (a spent credit or a refusal for credits is what turns the generator's paused on while it's open).
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const toast = { error: vi.fn(), success: vi.fn() };
vi.mock("sonner", () => ({ toast }));

const { ChangelogEntryActions, ChangelogSaving } = await import("./changelog");

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

const covers = { designs: ["title" as const, "pattern" as const], automatic: "title" as const, version: 1 };
const generator = { credits: true, paused: false, logo: null, bodyImages: [] };

type Props = Partial<Parameters<typeof ChangelogEntryActions>[0]>;
/** The page drawn again with other props (as router.refresh does), the dialog staying open. */
let rerender: (props: Props) => Promise<void> = async () => {};
async function publishDialog(props: Props = {}) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  rerender = (more) =>
    act(async () =>
      root.render(
        h(ChangelogSaving, null, h(ChangelogEntryActions, { projectSlug: "acme", number: 7, title: "Dark mode", published: false, postCount: 0, emails: 0, canDraftWithAi: false, covers, generator, part: "publish", ...props, ...more })),
      ),
    );
  await rerender({});
  await act(async () => button("Publish")!.click());
  return document.querySelector<HTMLElement>('[role="alertdialog"]')!;
}
const button = (text: string) => [...document.querySelectorAll("button")].findLast((each) => each.textContent?.trim() === text);
const radio = (name: string) => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((each) => each.closest("label")?.textContent?.trim() === name);
/** An answer from images.generate the test hands over when it likes. */
const held = () => {
  let answer!: (image: { id: string; url: string }) => void;
  let refuse!: (error: Error) => void;
  generated.mockImplementationOnce(() => new Promise((resolve, reject) => ((answer = resolve), (refuse = reject))));
  return { answer: (id: string) => act(async () => answer({ id, url: `https://media.example/${id}.png` })), refuse: (error: Error) => act(async () => refuse(error)) };
};

test("Generate makes an image, picked once it's in while Publish waits; Try again replaces it, and Publish makes it the cover", async () => {
  const dialog = await publishDialog();
  expect(radio("Title")!.checked).toBe(true);
  const first = held();
  button("Generate")!.focus();
  await act(async () => button("Generate")!.click());
  // Being made: it says so (read out by its status line), and Publish waits, still in the keyboard's reach.
  const status = () => dialog.querySelector('fieldset [role="status"]')!.textContent;
  expect(status()).toBe("Generating…");
  expect(button("Publish")!.getAttribute("aria-disabled")).toBe("true");
  expect(generated).toHaveBeenCalledWith(expect.objectContaining({ project: "acme", width: 1200, height: 630, prompt: expect.stringContaining("Dark mode") }));
  await first.answer("ai1");
  expect(status()).toBe("Cover generated");
  expect(radio("Generate")!.checked).toBe(true);
  // The keyboard's focus, on Generate's button while it was made, is on the image's radio now.
  expect(document.activeElement).toBe(radio("Generate"));
  expect(radio("Generate")!.closest("label")!.querySelector("img")!.getAttribute("src")).toBe("https://media.example/ai1.png");
  expect(button("Publish")!.getAttribute("aria-disabled")).not.toBe("true");

  const second = held();
  await act(async () => button("Try again")!.click());
  expect(status()).toBe("Generating…");
  expect(button("Publish")!.getAttribute("aria-disabled")).toBe("true");
  await second.answer("ai2");
  expect(status()).toBe("Cover generated");
  expect(radio("Generate")!.closest("label")!.querySelector("img")!.getAttribute("src")).toBe("https://media.example/ai2.png");

  // Tried again and failed: the toast says why, the status line doesn't say one came, and the image before stays picked.
  const third = held();
  await act(async () => button("Try again")!.click());
  await third.refuse(new TypeError("Failed to fetch"));
  expect(toast.error).toHaveBeenCalledWith("Couldn't reach Tuti. Try again.");
  expect(status()).toBe("");
  expect(radio("Generate")!.checked).toBe(true);
  expect(radio("Generate")!.closest("label")!.querySelector("img")!.getAttribute("src")).toBe("https://media.example/ai2.png");
  expect(button("Publish")!.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => button("Publish")!.click());
  expect(published).toHaveBeenCalledWith(expect.objectContaining({ number: 7, cover: undefined, coverImage: "ai2" }));
});

test("picking a design while one is made publishes that design; a failed one says why and leaves the pick it had", async () => {
  await publishDialog();
  const failing = held();
  await act(async () => button("Generate")!.click());
  // Tuti not reached (the network dropped).
  await failing.refuse(new TypeError("Failed to fetch"));
  expect(toast.error).toHaveBeenCalledWith("Couldn't reach Tuti. Try again.");
  expect(radio("Title")!.checked).toBe(true);
  expect(radio("Generate")).toBeUndefined();

  const slow = held();
  await act(async () => button("Generate")!.click());
  await act(async () => radio("Pattern")!.click());
  expect(button("Publish")!.getAttribute("aria-disabled")).not.toBe("true");
  // In after all: kept for Try again, not taking the pick.
  await slow.answer("ai1");
  expect(radio("Pattern")!.checked).toBe(true);
  await act(async () => button("Publish")!.click());
  expect(published).toHaveBeenCalledWith(expect.objectContaining({ cover: "pattern", coverImage: undefined }));
});

test("Generate is there only where the server makes images; out of credits it's off, saying why", async () => {
  await publishDialog({ generator: null });
  expect(button("Generate")).toBeUndefined();
  document.body.replaceChildren();
  await publishDialog({ generator: { ...generator, paused: true } });
  const off = button("Generate")!;
  expect(off.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(off.getAttribute("aria-describedby")!)?.textContent).toBe("This project is out of credits");
  await act(async () => off.click());
  expect(generated).not.toHaveBeenCalled();
});

test("Try again keeps the keyboard's focus when its retry spends the last credits", async () => {
  await publishDialog();
  const made = held();
  await act(async () => button("Generate")!.click());
  await made.answer("ai1");
  const again = held();
  const tryAgain = button("Try again")!;
  tryAgain.focus();
  await act(async () => tryAgain.click());
  await again.answer("ai2");
  // Each image spent credits: the page is read again after each.
  expect(refresh).toHaveBeenCalledTimes(2);
  // Out of credits now (the page read again): off, saying why, and still the same button, with the focus.
  await rerender({ generator: { ...generator, paused: true } });
  expect(button("Try again")).toBe(tryAgain);
  expect(document.activeElement).toBe(tryAgain);
  expect(tryAgain.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(tryAgain.getAttribute("aria-describedby")!)?.textContent).toBe("This project is out of credits");
  await act(async () => tryAgain.click());
  expect(generated).toHaveBeenCalledTimes(2);
});

test("Generate keeps the keyboard's focus when a refused first try leaves the project out of credits", async () => {
  await publishDialog();
  const refused = held();
  const generate = button("Generate")!;
  generate.focus();
  await act(async () => generate.click());
  await refused.refuse(
    new TRPCClientError("This project is out of credits", { result: { error: { message: "This project is out of credits", code: -32600, data: { code: "no_credits", httpStatus: 402 } } } }),
  );
  // Refused for credits: the page is read again (which brings paused back, as the rerender below does).
  expect(refresh).toHaveBeenCalledTimes(1);
  await rerender({ generator: { ...generator, paused: true } });
  expect(button("Generate")).toBe(generate);
  expect(document.activeElement).toBe(generate);
  expect(generate.getAttribute("aria-disabled")).toBe("true");
});

test("A Generate that couldn't reach Tuti spent nothing: the page isn't read again", async () => {
  await publishDialog();
  const lost = held();
  await act(async () => button("Generate")!.click());
  await lost.refuse(new TypeError("Failed to fetch"));
  expect(toast.error).toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
