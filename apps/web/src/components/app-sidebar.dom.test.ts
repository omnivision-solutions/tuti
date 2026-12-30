// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: () => {} }), usePathname: () => "/app", useParams: () => ({}) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: async () => {} } }));

const { AppSidebar } = await import("./app-sidebar");
const { SidebarProvider } = await import("@/components/ui/sidebar");

test("signing out leaves none of their unsaved replies in the browser (reply-drafts.ts)", async () => {
  localStorage.setItem("tuti-unsaved:u1/acme/7:id", JSON.stringify({ id: "id", kind: "reply", text: "Your refund is on its way.", at: Date.now() }));
  localStorage.setItem("theme", "dark");
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { name: "Olive Owner", email: "e2e-olive@example.com", image: null };
  await act(async () => root.render(h(SidebarProvider, null, h(AppSidebar, { projects: [], fallbackSlug: null, user } as never))));
  const press = (find: (item: HTMLElement) => boolean) => act(async () => [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(find)!.click());
  await press((button) => button.textContent.includes("Olive Owner"));
  await press((item) => item.textContent.trim() === "Sign out");
  expect(push).toHaveBeenCalledWith("/app/auth/sign-in");
  expect(Object.keys(localStorage)).toEqual(["theme"]);
  await act(async () => root.unmount());
});
