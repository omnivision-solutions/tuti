// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

import type { ProjectSummary } from "./app-sidebar";

vi.mock("next/navigation", () => ({ useParams: () => ({ project: "acme" }), usePathname: () => "/app/acme", useRouter: () => ({}) }));

const { AppSidebar } = await import("./app-sidebar");
const { SidebarProvider } = await import("./ui/sidebar");

const acme: ProjectSummary = { slug: "acme", name: "Acme", role: "OWNER", portalUrl: "https://acme.example.com", logo: null, logoDark: null, openConversations: 4, toTriage: 0, changesWaiting: 0, productsOff: [] };

test("a page shown before its title came gets the open count once it's there, with no title left over from the wait", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const sidebar = h(SidebarProvider, null, h(AppSidebar, { projects: [acme], fallbackSlug: null, user: { name: "Olive", email: "e2e-olive@example.com", image: null } }));
  // The page's title as Next.js renders it: React's own <title>, gone from the head until the next page's comes.
  const show = (title: string | null) => act(async () => root.render(h("div", null, title && h("title", { key: title }, title), sidebar)));
  const titles = () => [...document.head.querySelectorAll("title")].map((title) => title.textContent);

  await show("Inbox · Acme");
  expect(titles()).toEqual(["(4) Inbox · Acme"]);
  await show(null);
  await show("Dark mode · Acme");
  expect(titles()).toEqual(["(4) Dark mode · Acme"]);
  await act(async () => root.unmount());
});
