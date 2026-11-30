import { prisma } from "@tuti/db";
import { billingFile, configFile, startS3Fake } from "@tuti/testkit";
import { expect, onTestFinished, test, vi } from "vitest";

import { actAs, createProject, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { requestContext } from "../trpc/context";
import { createCaller } from "../trpc/server";

/** A caller as a request to /api/trpc on whatever host the request is on, with whoever actAs signed in. */
const caller = async () => createCaller(await requestContext(new Headers({ host: request.host, ...(request.cookie && { cookie: request.cookie }) })));

const TEAM_HTML = "<script>team()</script>";

test("a private portal's frame gives the team's HTML to someone who may not read it only on the team's own domain, never at Tuti's address", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  const project = await createProject(await signUp("Owner"));
  // A plan with custom domains, its portal private with the team's HTML.
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro", portalAccess: "PRIVATE", customHtml: TEAM_HTML } });
  const hostname = `help-${project.slug}.example.com`;
  await prisma.customDomain.create({ data: { projectId: project.id, hostname, verificationToken: "t", verifiedAt: new Date() } });
  actAs(null);

  // On the team's own domain (as its sign-in page runs it today): theirs.
  request.host = hostname;
  const own = await (await caller()).portal.frame({});
  expect(own).toMatchObject({ readable: false, ownOrigin: expect.stringContaining(hostname) });
  expect(own.brand?.customHtml).toBe(TEAM_HTML);

  // At Tuti's address for the portal (or a call to /api/trpc there): none, reader or not.
  onPortalHost(project.slug);
  const tuti = await (await caller()).portal.frame({});
  expect(tuti).toMatchObject({ readable: false, ownOrigin: null });
  expect(tuti.brand?.customHtml).toBe("");
  expect(JSON.stringify(tuti)).not.toContain("team()");
});

test("the portal's frame (open to anyone at /api/trpc) gives no one's id but the signed-in person's own, and a private portal's boards only to its readers", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true, slug: true } });
  actAs(null);
  const signedOut = await (await caller()).portal.frame({});
  expect(signedOut).toMatchObject({ name: project.name, readable: true, boards: [{ slug: board.slug }], you: null });
  for (const id of [owner.id, project.id, board.id]) {
    expect(JSON.stringify(signedOut)).not.toContain(id);
  }
  // Signed in: their own name, picture and id (the widget's key for them), no one else's.
  const reader = await signUp("Reader");
  actAs(reader);
  const signedIn = await (await caller()).portal.frame({});
  expect(signedIn.you).toEqual({ id: reader.id, name: "Reader", image: null });
  expect(JSON.stringify(signedIn)).not.toContain(owner.id);

  // Private, and they may not read it: the frame its sign-in page shows, without its boards.
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  const refused = await (await caller()).portal.frame({});
  expect(refused).toMatchObject({ name: project.name, readable: false, boards: [], newChangelog: false });
  expect(JSON.stringify(refused)).not.toContain(board.slug);
});

test("the frame and the shell send the portal's images as a link and its size, not their uploads' rows", async () => {
  const s3 = await startS3Fake();
  onTestFinished(() => s3.close());
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "READY", width: 400, height: 100 } });
  await prisma.project.update({ where: { id: project.id }, data: { brandLogoId: media.id, brandLogoDarkId: media.id, brandFaviconId: media.id, seoImageId: media.id } });
  onPortalHost(project.slug);
  // The team, signed in on their portal: every image of its look (each read checked against its output).
  actAs(owner);
  const image = { url: expect.stringContaining(media.id), width: 400, height: 100 };
  const { brand } = await (await caller()).portal.frame({});
  expect({ logo: brand?.logo, logoDark: brand?.logoDark, favicon: brand?.favicon, seoImage: brand?.seoImage }).toEqual({ logo: image, logoDark: image, favicon: image, seoImage: image });
  expect((await (await caller()).portal.shell({})).brand?.seoImage).toEqual(image);
});
