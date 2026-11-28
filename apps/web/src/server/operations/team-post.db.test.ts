import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import { generateMetadata } from "@/app/app/(workspace)/[project]/p/[number]/page";
import { FeedbackPane } from "@/components/feedback-pane";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";

/** A post's page (posts.team) and Feedback's pane beside the list (posts.pane), as they read through the router. */

async function setUp() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "Please." } });
  actAs(owner);
  return { owner, project };
}

test("Feedback's pane with a number no post has says so beside the list, not a page that isn't there", async () => {
  const { project } = await setUp();
  const pane = async (number: number) => renderToStaticMarkup(await FeedbackPane({ projectSlug: project.slug, number, close: "/back" }));
  // A post there: its read has it (rendering it needs the app's router, for its controls).
  expect((await (await callerNow()).posts.pane({ project: project.slug, number: 1 })).post).toMatchObject({ number: 1, title: "Dark mode" });
  expect(await pane(7)).toContain("There&#x27;s no post #7 here.");
  // Past what a post's number can be (a mistyped address): the same, without asking.
  expect(await pane(2 ** 31)).toContain(`There&#x27;s no post #${2 ** 31} here.`);
});

test("a post's page is titled with the post for the team; an address with no post is no title, not an error", async () => {
  const { project } = await setUp();
  const title = (number: string) => generateMetadata({ params: Promise.resolve({ project: project.slug, number }) } as never).then((metadata) => metadata.title);
  expect(await title("1")).toMatch(/^Dark mode/);
  expect(await title("x")).toBe("Feedback");
  expect(await title(String(2 ** 31))).toBe("Feedback");
  // Someone off the team, though they may post here (a public post): not its title, a page that isn't there.
  actAs(await signUp("Outsider"));
  await expect(title("1")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
});
