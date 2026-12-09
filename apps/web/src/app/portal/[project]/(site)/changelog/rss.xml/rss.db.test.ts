import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";
import { PREVIEW_READER_COOKIE } from "@/server/auth/portal-readers";
import { previewToken } from "@/server/auth/preview-session";
import { updateLanguages } from "@/server/operations/languages";

import { GET } from "./route";

test("the changelog feed lists published entries only, newest first, with text that can't break the XML", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const entry = (number: number, title: string, publishedAt: Date | null, extra: object = {}) =>
    prisma.changelogEntry.create({ data: { projectId: project.id, number, title, body: "", publishedAt, ...extra } });
  // Published before slugs (numberAddress): its guid stays its old address.
  await entry(1, "Old\u000Ber", new Date("2026-01-01T10:00:00Z"), { slug: "older", numberAddress: true }); // a control character XML forbids
  await entry(2, "Draft only", null);
  await entry(3, "Tags & <things>", new Date("2026-02-01T10:00:00Z"), {
    slug: "tags-things",
    tags: ["NEW", "BREAKING"],
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Use </description> freely" }] }] },
  });

  const response = await GET(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) });
  expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  const feed = await response.text();
  const titles = [...feed.matchAll(/<item><title[^>]*>(.*?)<\/title>/g)].map((m) => m[1]);
  expect(titles).toEqual(["Tags &amp; &lt;things&gt;", "Older"]);
  expect(feed).not.toContain("Draft only");
  const at = `http://${project.slug}.localhost:3100/changelog`;
  expect(feed).toContain(`<link>${at}/tags-things</link><guid isPermaLink="true">${at}/tags-things</guid>`);
  expect(feed).toContain(`<link>${at}/older</link><guid isPermaLink="true">${at}/1</guid>`);
  expect(feed).toContain("<pubDate>Sun, 01 Feb 2026 10:00:00 GMT</pubDate>");
  expect(feed).toContain("<category>New</category><category>Breaking</category>");
  expect(feed).toContain("<description>Use &lt;/description&gt; freely</description>");

  const missing = await GET(new Request("http://x"), { params: Promise.resolve({ project: "no-such-project" }) });
  expect(missing.status).toBe(404);
});

test("at a language's address, the feed has each entry in its version there where it's current, else the default language's, and says its language", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  await call(updateLanguages, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { languages: [{ code: "de", live: true, newPages: "manual" }] });
  const translated = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", body: "Switch themes.", publishedAt: new Date("2026-01-01T10:00:00Z") } });
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 2, title: "Faster search", body: "Quicker.", tags: ["NEW"], publishedAt: new Date("2026-02-01T10:00:00Z") } });
  await prisma.changelogTranslation.create({
    data: { entryId: translated.id, projectId: project.id, language: "de", automatic: false, title: "Dunkler Modus", body: "Wechsle das Design.", publishedAt: new Date() },
  });
  const feed = async () => (await GET(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
  try {
    request.headers = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de", "x-tuti-language-default": "en" };
    const german = await feed();
    expect([...german.matchAll(/<item><title[^>]*>(.*?)<\/title>/g)].map((m) => m[1])).toEqual(["Faster search", "Dunkler Modus"]);
    expect(german).toContain("<description>Wechsle das Design.</description>");
    expect(german).toContain("<language>de</language>");
    // The one not translated says its title and text are the default language's; its tags, and the translated one, are the feed's.
    expect(german).toContain('<item><title xml:lang="en">Faster search</title>');
    expect(german).toContain('<description xml:lang="en">Quicker.</description>');
    expect(german).toContain("<category>Neu</category>");
    expect(german).toContain("<item><title>Dunkler Modus</title>");
    expect(german).toContain(`<link>http://${project.slug}.localhost:3100/de/changelog/1</link>`);
    request.headers = { "x-tuti-language": "en", "x-tuti-language-default": "en" };
    const english = await feed();
    expect([...english.matchAll(/<item><title[^>]*>(.*?)<\/title>/g)].map((m) => m[1])).toEqual(["Faster search", "Dark mode"]);
    expect(english).toContain("<language>en</language>");
  } finally {
    request.headers = {};
  }
});

test("the team's preview of a language that isn't live is for them only: private, no-store; a live one's feed is kept in shared caches", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  const languages = (live: boolean) =>
    call(updateLanguages, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { languages: [{ code: "de", live, newPages: "manual" }] });
  const cache = async () => (await GET(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).headers.get("cache-control");
  try {
    request.headers = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de", "x-tuti-language-default": "en" };
    await languages(false);
    // Asked by someone who isn't the team (the language's headers in front of the route all the same): none.
    expect((await GET(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).status).toBe(404);
    request.cookie = `${PREVIEW_READER_COOKIE}=${previewToken(project.id, owner.id)}`;
    expect(await cache()).toBe("private, no-store");
    await languages(true);
    expect(await cache()).toBe("public, max-age=300");
    request.headers = { "x-tuti-language": "en", "x-tuti-language-default": "en" };
    expect(await cache()).toBe("public, max-age=300");
  } finally {
    request.headers = {};
    request.cookie = "";
  }
});
