import { billingFile, configFile, startS3Fake } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { afterEach, expect, test, vi } from "vitest";

import { portalUrl } from "@/lib/hosts";
import { lastingImage } from "@/server/media-urls";
import { updateLanguages } from "@/server/operations/languages";
import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { GET, OPTIONS } from "./route";

afterEach(() => vi.unstubAllEnvs());

const days = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

test("the widget learns when the latest announcement was: recent, announced and published only; any site may ask", async () => {
  const project = await createProject(await signUp());
  const entry = (number: number, publishedAt: Date | null, announced: boolean) =>
    prisma.changelogEntry.create({ data: { projectId: project.id, number, title: `Entry ${number}`, publishedAt, announced } });
  await entry(1, days(40), true); // too old
  await entry(2, days(5), true); // the one
  await entry(3, days(1), false); // published quietly
  await entry(4, null, true); // still a draft

  const ask = (slug: string) => GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${slug}`));
  const response = await ask(project.slug);
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const { latest } = (await response.json()) as { latest: string };
  expect(Math.abs(new Date(latest).getTime() - days(5).getTime())).toBeLessThan(60_000);
  // With What's new turned off (Customize → Widget), it's still sent, with the part said to be off: the page may open it itself.
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["whatsNew"] } });
  expect((await (await ask(project.slug)).json()) as object).toMatchObject({ latest, hidden: ["whatsNew"] });

  expect((await (await ask("no-such-project")).json()) as object).toEqual({ latest: null, launcher: null, inbox: false, hidden: [], colorScheme: "system", now: expect.any(String) });
  expect((await ask("../bad")).status).toBe(404);
  // Browsers that preflight (extensions, proxies adding headers) get a yes.
  expect(OPTIONS().headers.get("access-control-allow-origin")).toBe("*");
});

test("a private portal's latest announcement isn't said to anyone who asks; only that it's private, so the script asks for whoever it signs in", async () => {
  const project = await createProject(await signUp());
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt: days(1), announced: true } });
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  const ask = async () => (await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`))).json()) as object;
  expect(await ask()).toMatchObject({ latest: null, private: true });
  // What's new turned off: still private (the page may open What's new itself); the script leaves it out of the launcher's dot.
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["whatsNew"] } });
  expect(await ask()).toMatchObject({ latest: null, private: true, hidden: ["whatsNew"] });
});

test("the widget learns how its launcher looks (name, colour with readable text, corner and icon; not the quick links), the project's colour scheme and whether the inbox is on", async () => {
  // Without plans, whatever the environment says: the icon is served on every plan then (launcher-icon.db.test.ts has the rest).
  vi.stubEnv("BILLING_CONFIG", "");
  const project = await createProject(await signUp());
  const ask = async () =>
    (await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`))).json()) as object;
  expect(await ask()).toEqual({ latest: null, launcher: { label: "Feedback", color: null, textColor: null, position: "bottom-right", icon: "chat", iconUrl: null }, inbox: false, hidden: [], colorScheme: "system", languages: ["en"], now: expect.any(String) });

  await prisma.project.update({
    where: { id: project.id },
    data: {
      widgetLabel: "Help & ideas",
      widgetColor: "#facc15",
      widgetPosition: "bottom-left",
      widgetIcon: "megaphone",
      widgetLinks: [{ label: "Status", url: "https://status.example.com" }],
      // The support inbox: the script then asks about the team's messages to whoever the page signs in.
      supportInbox: true,
      // Customize → Branding's colour scheme: the button and panel's, where the site doesn't pick one.
      colorScheme: "dark",
    },
  });
  expect(await ask()).toEqual({
    latest: null,
    launcher: { label: "Help & ideas", color: "#facc15", textColor: "#000000", position: "bottom-left", icon: "megaphone", iconUrl: null },
    inbox: true,
    hidden: [],
    colorScheme: "dark",
    languages: ["en"],
    now: expect.any(String),
  });
  // Without a colour of its own, the launcher is the portal's accent (Settings → Branding), not Tuti's green.
  await prisma.project.update({ where: { id: project.id }, data: { widgetColor: null, brandColor: "#7c3aed" } });
  expect(await ask()).toMatchObject({ launcher: { color: "#7c3aed", textColor: "#ffffff" } });
  // An accent that wouldn't stand out on a light page (or a dark one) leaves it the brand green, which has a shade for each.
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#fde047" } });
  expect(await ask()).toMatchObject({ launcher: { color: null, textColor: null } });
  // Messages' tab hidden is Messages off (ST14: chat's one switch), the support inbox on or not: the script asks about no
  // messages, and keeps the launcher's dot for the other parts.
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["messages"] } });
  expect(await ask()).toMatchObject({ inbox: false, hidden: ["messages"] });
  // The inbox switched off (operations/products.ts): the script asks about no messages.
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: [], productsOff: ["INBOX"] } });
  expect(await ask()).toMatchObject({ inbox: false });
});

test("read from one of the team's sites, the widget counts as added (Home's Get set up); from the app, or its portal, it doesn't", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const from = (origin: string) => GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`, { headers: { origin } }));
  const seen = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { widgetSeenAt: true } })).widgetSeenAt;
  await from(new URL(process.env.APP_URL!).origin);
  await from(new URL(portalUrl(project.slug)).origin);
  expect(await seen()).toBeNull();
  await from("https://www.acme.example");
  expect(await seen()).not.toBeNull();
});

test("the portal at its own address doesn't count as one of the team's sites either", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro" } });
  const hostname = `help-${project.slug}.example.com`;
  await prisma.customDomain.create({ data: { projectId: project.id, hostname, verificationToken: "t", verifiedAt: new Date() } });
  const { protocol, port } = new URL(portalUrl(project.slug));
  const from = (origin: string) => GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`, { headers: { origin } }));
  await from(`${protocol}//${hostname}${port ? `:${port}` : ""}`);
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { widgetSeenAt: true } })).widgetSeenAt).toBeNull();
});

test("a portal under a path of the team's site: the site still counts (the widget may be on it)", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { plan: "business" } });
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  await prisma.siteMount.create({ data: { projectId: project.id, origin: "https://www.acme.example", path: "/portal", verificationToken: "t", verifiedAt: new Date() } });
  // With a custom domain too (links go to the mount; the portal is still served there): that domain isn't the team's site.
  await prisma.customDomain.create({ data: { projectId: project.id, hostname: `help-${project.slug}.example.com`, verificationToken: "t", verifiedAt: new Date() } });
  const seen = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { widgetSeenAt: true } })).widgetSeenAt;
  const from = (origin: string) => GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`, { headers: { origin } }));
  await from(`https://help-${project.slug}.example.com`);
  expect(await seen()).toBeNull();
  await from("https://www.acme.example");
  expect(await seen()).not.toBeNull();
});

test("the portal's own tag (from=portal) never counts, even under a path of the team's site", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { plan: "business" } });
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  await prisma.siteMount.create({ data: { projectId: project.id, origin: "https://www.acme.example", path: "/portal", verificationToken: "t", verifiedAt: new Date() } });
  const seen = async () => (await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { widgetSeenAt: true } })).widgetSeenAt;
  const res = await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}&from=portal`, { headers: { origin: "https://www.acme.example" } }));
  expect(res.status).toBe(200);
  expect(await seen()).toBeNull();
});

test("an opaque origin (a browser extension's) is no site: the settings still come back, and nothing is counted", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const response = await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`, { headers: { origin: "chrome-extension://abcdef" } }));
  expect(response.status).toBe(200);
  expect(response.headers.get("vary")).toBe("Origin");
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { widgetSeenAt: true } })).widgetSeenAt).toBeNull();
});

test("with the popup on, the widget learns the latest announcement itself: its slug, title, a short plain excerpt, cover and reaction counts; on by default, and never for a private portal", async () => {
  const s3 = await startS3Fake();
  try {
    for (const [name, value] of Object.entries(s3.env)) {
      vi.stubEnv(name, value);
    }
    const owner = await signUp();
    const project = await createProject(owner);
    const cover = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "READY", width: 1200, height: 600 } });
    await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Older", body: "Old news", publishedAt: days(3), announced: true } });
    const entry = await prisma.changelogEntry.create({
      data: {
        projectId: project.id,
        number: 2,
        slug: "dark-mode",
        title: "Dark mode",
        // Opening with a video: the excerpt is its words, as the changelog's list shows them, not the video's address.
        body: "https://www.youtube.com/watch?v=abc123\n\nDark mode\n\nis here.",
        content: {
          type: "doc",
          content: [
            { type: "video", attrs: { src: "https://www.youtube.com/watch?v=abc123" } },
            { type: "paragraph", content: [{ type: "text", text: "Dark mode" }] },
            { type: "paragraph", content: [{ type: "text", text: "is here." }] },
          ],
        },
        publishedAt: days(1),
        announced: true,
        coverId: cover.id,
      },
    });
    const ask = async () => (await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`))).json()) as Record<string, unknown>;
    // Its reaction counts, public on the portal too (whose they are is /api/widget/seen's, per person).
    await prisma.changelogReaction.create({ data: { entryId: entry.id, userId: owner.id, kind: "HEART" } });

    // On by default (a new project's): the card, and when this answer was made (the script's record of the visit).
    const before = Date.now();
    const { announcement, now } = (await ask()) as { announcement: Record<string, unknown>; now: string };
    expect(announcement).toEqual({
      slug: "dark-mode",
      title: "Dark mode",
      excerpt: "Dark mode is here.",
      image: lastingImage(cover)!.url,
      reactions: { thumbs_up: 0, heart: 1, tada: 0 },
    });
    // Ten seconds early, so a publish still committing when this answer was made counts as after this visit.
    expect(new Date(now).getTime()).toBeGreaterThanOrEqual(before - 11_000);
    expect(new Date(now).getTime()).toBeLessThanOrEqual(Date.now() - 10_000);

    // Turned off: only when, as before.
    await prisma.project.update({ where: { id: project.id }, data: { widgetPopup: false } });
    expect((await ask()).announcement).toBeUndefined();
    await prisma.project.update({ where: { id: project.id }, data: { widgetPopup: true } });

    // The changelog switched off (operations/products.ts): nothing about it, card or when, as What's new refuses.
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["CHANGELOG"] } });
    const changelogOff = await ask();
    expect(changelogOff.latest).toBeNull();
    expect(changelogOff.announcement).toBeUndefined();
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });

    // A private portal: nothing about its changelog, popup or not.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    const answer = await ask();
    expect(answer).toMatchObject({ latest: null, private: true });
    expect(answer.announcement).toBeUndefined();
  } finally {
    await s3.close();
  }
});

test("the popup's card in the language the script asks for, where it's live and the entry is translated into it; else the default language's", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { widgetPopup: true } });
  await call(updateLanguages, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {
    languages: [
      { code: "de", live: true, newPages: "manual" },
      { code: "fr", live: true, newPages: "manual" },
      { code: "es", live: false, newPages: "manual" },
    ],
  });
  const entry = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, slug: "dark-mode", title: "Dark mode", body: "Switch themes.", publishedAt: days(1), announced: true } });
  for (const language of ["de", "es"]) {
    await prisma.changelogTranslation.create({
      data: { entryId: entry.id, projectId: project.id, language, automatic: false, title: `Dunkelmodus (${language})`, body: "Wechsle das Design.", publishedAt: new Date() },
    });
  }
  const card = async (query = "") =>
    ((await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}${query}`))).json()) as { announcement: Record<string, unknown> })
      .announcement;

  expect(await card("&language=de")).toMatchObject({ slug: "dark-mode", title: "Dunkelmodus (de)", excerpt: "Wechsle das Design.", lang: "de" });
  // A region's code, or the browser's languages as an Accept-Language list (docs/plan.md L20): the first the portal serves.
  for (const asked of ["de-AT", "sv,de-CH;q=0.9,en;q=0.8"]) {
    expect(await card(`&language=${encodeURIComponent(asked)}`)).toMatchObject({ title: "Dunkelmodus (de)", lang: "de" });
  }
  // The default language asked first: its own.
  expect(await card(`&language=${encodeURIComponent("en-GB,de")}`)).toMatchObject({ title: "Dark mode", lang: "en" });
  // Not translated into French: the default language's, saying so.
  expect(await card("&language=fr")).toMatchObject({ title: "Dark mode", excerpt: "Switch themes.", lang: "en" });
  // A language that isn't live (the team's to preview, not visitors'), or none asked: the default language's.
  expect(await card("&language=es")).toMatchObject({ title: "Dark mode", lang: "en" });
  const none = await card();
  expect(none).toMatchObject({ title: "Dark mode" });
  expect(none.lang).toBeUndefined();
  // The portal's languages for the script, its default first, then the live ones (Spanish isn't).
  const answer = (await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`))).json()) as { languages: string[] };
  expect(answer.languages).toEqual(["en", "de", "fr"]);
});

test("the launcher's label in the language the script asks for, where the team's is translated there; else as written", async () => {
  const owner = await signUp();
  const project = await createProject(owner);
  await call(updateLanguages, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {
    languages: [
      { code: "de", live: true, newPages: "manual" },
      { code: "es", live: false, newPages: "manual" },
    ],
  });
  await prisma.project.update({
    where: { id: project.id },
    data: {
      widgetLabel: "Help & ideas",
      widgetTranslations: { de: { auto: false, texts: { "Help & ideas": "Hilfe & Ideen" } }, es: { auto: false, texts: { "Help & ideas": "Ayuda" } } },
    },
  });
  const launcher = async (query = "") =>
    ((await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}${query}`))).json()) as { launcher: { label: string; lang?: string } }).launcher;
  const label = async (query = "") => (await launcher(query)).label;
  // With its language, for the panels it names.
  expect(await launcher("&language=de")).toMatchObject({ label: "Hilfe & Ideen", lang: "de" });
  expect(await label(`&language=${encodeURIComponent("de-AT,en;q=0.8")}`)).toBe("Hilfe & Ideen");
  // A language that isn't live, or none asked: the team's as written, with no language said (the page's applies).
  expect(await launcher("&language=es")).toEqual(expect.objectContaining({ label: "Help & ideas" }));
  expect((await launcher("&language=es")).lang).toBeUndefined();
  expect((await launcher()).lang).toBeUndefined();
  expect(await label()).toBe("Help & ideas");
});
