// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";

const router = { refresh: () => {} };
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
const client = {};
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => client, alone: {}, widgetCall: () => ({}), errorMessage: String }));
const editorAsked = vi.fn();
vi.mock("@/components/rich-editor", () => (editorAsked(), { RichEditor: () => null }));

const { WidgetFeedback } = await import("./widget-feedback-tab");
const { PortalIntl } = await import("./portal-language");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("the widget's Feedback asks for the post editor as the tab opens, before a form is, so New post's details needn't wait for it", async () => {
  const board = { slug: "ideas", name: "Ideas", count: 0, statuses: [], button: "New post", postButton: "Post", heading: "New idea", titlePlaceholder: "", detailsPlaceholder: "" };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  expect(editorAsked).not.toHaveBeenCalled();
  const tab = h(WidgetFeedback, { projectSlug: "acme", boards: [board], portalSignedIn: false, mediaUrls: null, screenshots: false, ideas: [], address: {} });
  await act(async () => root.render(h(PortalIntl, { language: "en", teamLanguage: "en", children: tab })));
  await vi.waitFor(() => expect(editorAsked).toHaveBeenCalledOnce());
  expect(container.querySelector("form")).toBeNull();
  await act(async () => root.unmount());
});
