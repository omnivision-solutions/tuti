// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";

const refresh = vi.fn();
const router = { refresh };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const { RefreshFor } = await import("./refresh-for");

test("the page is read again every 3 seconds for as long as asked, its own refreshes not starting it over, then no more", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = () => act(async () => root.render(h(RefreshFor, { ms: 15_000 })));
  // Each refresh renders the page again.
  refresh.mockImplementation(() => void render());
  await render();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(refresh).toHaveBeenCalledTimes(5);
  await act(async () => root.unmount());
});
