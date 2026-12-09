import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { createPost } from "@/server/operations/create";
import { call } from "@/test/call";
import { actAs, createProject, signUp } from "@/test/helpers";

import BoardPage from "./feedback/[board]/page";

// The idea box's router and the tabs' links.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/feedback/feature-requests",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

/** A row's comment count (and a board's default line): "· 3 comments" (or "1 comment") after when, in words everyone reads; none at 0. */
test("a board's rows say how many comments in words after when, and nothing for none", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const actor = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const many = await call(createPost, actor, { board: "feature-requests", title: "Dark mode" });
  const one = await call(createPost, actor, { board: "feature-requests", title: "Offline mode" });
  await call(createPost, actor, { board: "feature-requests", title: "Calendar sync" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: many.number }, data: { commentCount: 3 } });
  await prisma.post.updateMany({ where: { projectId: project.id, number: one.number }, data: { commentCount: 1 } });

  actAs(null);
  const html = renderToStaticMarkup(
    await BoardPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests" }), searchParams: Promise.resolve({}) } as never),
  );
  expect(html).toContain("</time> · 3 comments</span>");
  expect(html).toContain("</time> · 1 comment</span>");
  expect(html).not.toContain("0 comments");
  // A board with no description of its own says how it works under its name.
  expect(html).toContain("Vote for the ideas you want most, or share your own.");
});

test("a ?status= or ?sort= longer than any there is is none: the board's page still opens, as with any other it doesn't know", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await call(createPost, { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  actAs(null);
  const searchParams = { status: "x".repeat(41), sort: "y".repeat(41) };
  const html = renderToStaticMarkup(
    await BoardPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests" }), searchParams: Promise.resolve(searchParams) } as never),
  );
  expect(html).toContain("Dark mode");
});
