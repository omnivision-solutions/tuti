import type { ImportSource } from "@tuti/db";
import { IMPORT_SOURCES as JOB_SOURCES } from "@tuti/jobs";
import { expect, test } from "vitest";

import { homeInvitationsToSend, importAt, importBrief, importNote, IMPORT_PARTS, IMPORT_SOURCES, type ImportSourceInfo, importProgress, importSummary, kindCount, missingNeed, onHome, offeredSources, oneTool, partBrings, partDescription, pickPart } from "./import-parts";

// The parts as the plan has them, Feedback and Inbox needing Contacts (only Contacts is built so far).
const parts = { contacts: { needs: [] }, feedback: { needs: ["contacts"] }, docs: { needs: [] }, inbox: { needs: ["contacts"] } };

test("ticking a part ticks what it needs; unticking one unticks what needs it", () => {
  expect(pickPart([], "feedback", true, parts)).toEqual(["contacts", "feedback"]);
  expect(pickPart(["docs"], "inbox", true, parts)).toEqual(["contacts", "docs", "inbox"]);
  expect(pickPart(["contacts", "feedback", "docs", "inbox"], "contacts", false, parts)).toEqual(["docs"]);
  expect(pickPart(["contacts", "feedback", "inbox"], "feedback", false, parts)).toEqual(["contacts", "inbox"]);
  expect(pickPart(["contacts"], "docs", true, parts)).toEqual(["contacts", "docs"]);
});

test("a picked part without what it needs is named", () => {
  expect(missingNeed(["feedback"], parts)).toEqual({ part: "feedback", need: "contacts" });
  expect(missingNeed(["contacts", "feedback", "inbox"], parts)).toBeNull();
  expect(missingNeed(["contacts"], IMPORT_PARTS)).toBeNull();
});

test("counts in words", () => {
  expect(kindCount("contacts", 1)).toBe("1 contact");
  expect(kindCount("contacts", 1200)).toBe("1,200 contacts");
});

test("an import's summary: what came across, what was left out and why, and why it stopped", () => {
  const run = { state: "done", counts: { contacts: { imported: 3, leftOut: {} } }, error: null } as never;
  expect(importSummary(run)).toBe("3 contacts brought across.");
  expect(importSummary({ state: "running", counts: {}, error: null } as never)).toBe("Starting…");
  // Old addresses redirected aren't brought across: said apart.
  const redirected = { articles: { imported: 4, leftOut: {} }, oldAddresses: { imported: 4, leftOut: {} } };
  expect(importSummary({ state: "done", counts: redirected, error: null } as never)).toBe("4 articles brought across; 4 old addresses redirected.");
  expect(importSummary({ state: "running", counts: redirected, error: null } as never)).toBe("4 articles so far; 4 old addresses redirected.");
  // Those not redirected are still said, as left out (their own kind, notRedirected).
  const notAll = { ...redirected, notRedirected: { imported: 0, leftOut: { "taken by the portal's own pages (not redirected)": 1 } } };
  expect(importSummary({ state: "done", counts: notAll, error: null } as never)).toBe(
    "4 articles brought across; 4 old addresses redirected. Left out: 1 old address taken by the portal's own pages (not redirected).",
  );
  // In the kinds' order, however the database ordered them.
  const counts = { contacts: { imported: 3, leftOut: {} }, attachments: { imported: 1, leftOut: {} }, conversations: { imported: 4, leftOut: {} } };
  expect(importSummary({ state: "done", counts, error: null } as never)).toBe("3 contacts, 4 conversations, 1 attachment brought across.");
  // In the kinds' order, whatever order the counts come in; a kind only left out isn't among what's brought.
  expect(
    importSummary({ state: "done", counts: { images: { imported: 0, leftOut: { "that couldn't be fetched": 1 } }, articles: { imported: 2, leftOut: {} }, collections: { imported: 1, leftOut: {} } }, error: null } as never),
  ).toBe("1 collection, 2 articles brought across. Left out: 1 image that couldn't be fetched.");
  expect(importSummary({ state: "failed", counts: { contacts: { imported: 1, leftOut: { "without a name": 2 } } }, error: "Featurebase couldn't be reached." } as never)).toBe(
    "1 contact brought across. Left out: 2 contacts without a name. Featurebase couldn't be reached.",
  );
  // In the import's order whatever order the counts are kept in; a kind only left out isn't said to be brought.
  const feedback = { notes: { imported: 1, leftOut: {} }, posts: { imported: 5, leftOut: {} }, images: { imported: 0, leftOut: { "too large": 1 } }, contacts: { imported: 3, leftOut: {} } };
  expect(importSummary({ state: "done", counts: feedback, error: null } as never)).toBe("3 contacts, 5 posts, 1 note brought across. Left out: 1 image too large.");
});

test("Home shows an import while it runs and for three days after it ended", () => {
  const now = Date.parse("2026-11-05T12:00:00Z");
  expect(onHome({ state: "running", finishedAt: null } as never, now)).toBe(true);
  expect(onHome({ state: "done", finishedAt: "2026-11-03T12:00:00Z" } as never, now)).toBe(true);
  expect(onHome({ state: "failed", finishedAt: "2026-11-02T11:00:00Z" } as never, now)).toBe(false);
});

test("each part's place: done before the step under way, the next one after it, the rest waiting; what each brought and left out", () => {
  const counts = {
    invitations: { imported: 2, leftOut: { "for people already invited": 1 } },
    contacts: { imported: 1300, leftOut: {} },
    posts: { imported: 4, leftOut: {} },
    images: { imported: 1, leftOut: {} },
    // The help center's images are its own, never feedback's.
    articleImages: { imported: 0, leftOut: { "too large": 2 } },
  };
  const run = (state: string, step: string | null) => ({ state, step, parts: ["inbox", "docs", "feedback", "contacts", "team"], counts }) as never;
  const states = (r: never) => importProgress(r).map(({ part, state }) => `${part} ${state}`);
  // In the order the import runs them, whatever order they were picked in.
  expect(states(run("running", "contacts"))).toEqual(["team done", "contacts now", "feedback next", "docs waiting", "inbox waiting"]);
  expect(importAt(run("running", "contacts"))).toBe("Part 2 of 5");
  // A part's later step is still that part.
  expect(states(run("running", "votes"))).toEqual(["team done", "contacts done", "feedback now", "docs next", "inbox waiting"]);
  expect(importProgress(run("running", "votes"))[2]).toMatchObject({ step: "votes", brought: [["4", "posts"], ["1", "image"]], leftOut: [] });
  // Reading which posts are approved is part of the posts.
  expect(importProgress(run("running", "approvals"))[2]).toMatchObject({ state: "now", step: "posts" });
  expect(importProgress(run("running", "docs-content"))[3]).toMatchObject({ state: "now", brought: [], leftOut: ["2 images in articles too large"], leftOutCount: 2 });
  // An import from before they were counted apart, without feedback: its images are the help center's.
  const older = { state: "done", step: null, parts: ["docs"], counts: { articles: { imported: 3, leftOut: {} }, images: { imported: 0, leftOut: { "too large": 1 } } } } as never;
  expect(importProgress(older)).toEqual([{ part: "docs", state: "done", step: null, brought: [["3", "articles"]], leftOut: ["1 image too large"], leftOutCount: 1, skipped: 0 }]);
  expect(importProgress(run("running", "contacts"))[0]).toMatchObject({ brought: [["2", "invitations"]], leftOut: ["1 invitation for people already invited"] });
  // Failed, where it stopped; done, all of them.
  expect(states(run("failed", "posts"))).toEqual(["team done", "contacts done", "feedback stopped", "docs waiting", "inbox waiting"]);
  expect(importAt(run("failed", "posts"))).toBeNull();
  expect(states(run("done", null))).toEqual(["team done", "contacts done", "feedback done", "docs done", "inbox done"]);
  // Profile pictures last, after the inbox; one from before they were a part counted them in feedback.
  const pictures = { ...(run("running", "avatars") as object), parts: ["contacts", "feedback", "inbox", "avatars"], counts: { avatars: { imported: 800, leftOut: {} } } } as never;
  expect(states(pictures)).toEqual(["contacts done", "feedback done", "inbox done", "avatars now"]);
  expect(importProgress(pictures)[3]).toMatchObject({ brought: [["800", "profile pictures"]] });
  const before = { state: "done", step: null, parts: ["contacts", "feedback"], counts: { avatars: { imported: 2, leftOut: {} } } } as never;
  expect(importProgress(before)[1]).toMatchObject({ part: "feedback", brought: [["2", "profile pictures"]] });
  // One that stopped at Feedback's avatars then: where it stopped is still Feedback.
  const stopped = { state: "failed", step: "avatars", parts: ["contacts", "feedback"], counts: { contacts: { imported: 3, leftOut: {} } } } as never;
  expect(importProgress(stopped).map(({ part, state }) => `${part} ${state}`)).toEqual(["contacts done", "feedback stopped"]);
  expect(importProgress(stopped)[0]).toMatchObject({ brought: [["3", "contacts"]] });
});

test("the changelog runs after feedback and says its own images, apart from feedback's and the help center's", () => {
  const counts = { images: { imported: 4, leftOut: {} }, changelogEntries: { imported: 29, leftOut: {} }, changelogImages: { imported: 6, leftOut: { "that couldn't be fetched": 1 } } };
  const run = { state: "running", step: "changelog", parts: ["docs", "changelog", "feedback", "contacts"], counts } as never;
  expect(importProgress(run).map(({ part, state }) => `${part} ${state}`)).toEqual(["contacts done", "feedback done", "changelog now", "docs next"]);
  expect(importProgress(run)[2]).toMatchObject({ brought: [["29", "changelog entries"], ["6", "images in the changelog"]], leftOut: ["1 image in the changelog that couldn't be fetched"] });
});

test("under an import's title: the part under way, that it's waiting for its tool when it is, or why it stopped", () => {
  const run = (data: object) => ({ source: "featurebase", state: "running", step: "contacts", error: null, resumesAt: null, parts: ["team", "contacts"], counts: {}, ...data }) as never;
  expect(importNote(run({}))).toBe("Part 2 of 2.");
  expect(importNote(run({ resumesAt: "2026-11-24T10:00:00.000Z" }))).toBe("Part 2 of 2. Paused for now, waiting for Featurebase to answer again (or for a hiccup of Tuti's to pass). It picks up again by itself.");
  expect(importNote(run({ source: "website", parts: ["docs"], step: "docs-content", resumesAt: "2026-11-24T10:00:00.000Z" }))).toBe(
    "Part 1 of 1. Paused for now, waiting for your help center to answer again (or for a hiccup of Tuti's to pass). It picks up again by itself.",
  );
  // Uploaded files don't answer: Tuti couldn't read them.
  expect(importNote(run({ source: "csv", parts: ["contacts"], resumesAt: "2026-11-24T10:00:00.000Z" }))).toBe("Part 1 of 1. Paused for now: Tuti couldn't read your files. It picks up again by itself.");
  expect(importNote(run({ state: "failed", error: "Featurebase couldn't be reached." }))).toBe("Featurebase couldn't be reached.");
  expect(importNote(run({ state: "done", step: null }))).toBeNull();
});

test("an import in a line, as Home's card says it", () => {
  const counts = { contacts: { imported: 1300, leftOut: {} } };
  const run = (state: string, step: string | null, error: string | null = null) => ({ state, step, error, parts: ["team", "contacts", "feedback"], counts }) as never;
  expect(importBrief(run("running", "contacts"))).toBe("Part 2 of 3: Contacts, 1,300 contacts so far.");
  expect(importBrief(run("running", "posts"))).toBe("Part 3 of 3: Feedback, starting.");
  expect(importBrief(run("failed", "posts", "Featurebase couldn't be reached."))).toBe("Stopped at Feedback. Featurebase couldn't be reached.");
  // Only the parts that brought something.
  expect(importBrief(run("done", null))).toBe("Contacts brought across.");
  // Importing again: everything already here is left out, page after page, which isn't "starting".
  const again = (state: string, step: string | null) =>
    ({ state, step, error: null, parts: ["team", "contacts"], counts: { invitations: { imported: 0, leftOut: { x: 1 } }, contacts: { imported: 0, leftOut: { "already brought across earlier": 1300 } } } }) as never;
  expect(importBrief(again("running", "contacts"))).toBe("Part 2 of 2: Contacts, nothing new so far (1,300 skipped, brought earlier).");
  expect(importBrief(again("done", null))).toBe("Nothing new brought across.");
  // Only new messages in conversations brought earlier: Inbox brought them.
  const messages = {
    state: "done",
    step: null,
    error: null,
    parts: ["contacts", "inbox"],
    counts: { messages: { imported: 2, leftOut: {} }, conversations: { imported: 0, leftOut: { "already brought across earlier": 3 } } },
  } as never;
  expect(importSummary(messages)).toBe("2 new messages in conversations already here brought across. Skipped what was already brought across earlier.");
  expect(importProgress(messages)[1]).toMatchObject({ part: "inbox", brought: [["2", "new messages in conversations already here"]], leftOut: [], skipped: 3 });
  expect(importBrief(messages)).toBe("Inbox brought across.");
});

test("the team needs nothing, and nothing needs it: unticking Contacts leaves it ticked; its invitations are counted in words", () => {
  expect(IMPORT_PARTS.team.needs).toEqual([]);
  expect(pickPart(["team", "contacts", "feedback"], "contacts", false, IMPORT_PARTS)).toEqual(["team"]);
  expect(pickPart(["contacts"], "team", true, IMPORT_PARTS)).toEqual(["team", "contacts"]);
  expect(kindCount("invitations", 2)).toBe("2 invitations");
});

test("Home says how many invitations wait to be sent only to owners and admins (who can send them), once the import ended", () => {
  const run = (state: string) => ({ state, invitationsToSend: 2 }) as unknown as Parameters<typeof homeInvitationsToSend>[0];
  expect(homeInvitationsToSend(run("done"), true)).toBe(2);
  expect(homeInvitationsToSend(run("done"), false)).toBe(0);
  expect(homeInvitationsToSend(run("running"), true)).toBe(0);
});

test("the sources the app offers are the ones the jobs read, each with a check for every part it offers", () => {
  expect(Object.keys(IMPORT_SOURCES).map((key) => key.toUpperCase()).sort()).toEqual(Object.keys(JOB_SOURCES).sort());
  for (const [key, source] of Object.entries(IMPORT_SOURCES)) {
    const job = JOB_SOURCES[key.toUpperCase() as ImportSource];
    expect(job.credential).toBe(source.credential.kind);
    expect(Object.keys(job.connect("key", { deadline: 0 }).checks).sort()).toEqual([...source.parts].sort());
  }
});

test("a source says what a part brings from it where that isn't what it brings from every source", () => {
  expect(partDescription(IMPORT_SOURCES.ferndesk, "contacts")).toBe("Your help center's users, with their attributes, as Users.");
  expect(partDescription(IMPORT_SOURCES.ferndesk, "inbox")).toBe("Your helpdesk's conversations with their notes and files, and your AI assistant's chats, closed, as the Inbox. Nothing is emailed.");
  expect(partDescription(IMPORT_SOURCES.ferndesk, "docs")).toBe(IMPORT_PARTS.docs.description);
  expect(partDescription(IMPORT_SOURCES.featurebase, "contacts")).toBe(IMPORT_PARTS.contacts.description);
});

test("a source's few words on a part never promise what it hasn't: wherever it describes a part its own way, it has its own few words too", () => {
  // Frill and Nolt give no custom fields.
  expect(partBrings(IMPORT_SOURCES.frill, "contacts")).toBe("Your users' names and email addresses");
  expect(partBrings(IMPORT_SOURCES.nolt, "contacts")).toBe("Your board's users");
  expect(partBrings(IMPORT_SOURCES.featurebase, "contacts")).toBe(IMPORT_PARTS.contacts.brings);
  for (const source of Object.values(IMPORT_SOURCES) as ImportSourceInfo[]) {
    // Canny's changelog differs only in what the few words don't say (types, scheduled entries).
    const own = Object.keys(source.partDescriptions ?? {}).filter((part) => !(source === IMPORT_SOURCES.canny && part === "changelog"));
    expect(Object.keys(source.partBrings ?? {}).sort()).toEqual(own.sort());
  }
});

test("the tool imported records came from, by name: none when they came from more than one, or there are none", () => {
  expect(oneTool(["FERNDESK", "FERNDESK"])).toBe("Ferndesk");
  expect(oneTool(["FEATUREBASE", "FERNDESK"])).toBeNull();
  expect(oneTool([])).toBeNull();
});

test("CSV files are offered only in Settings → Import & export, and only where files can be uploaded", () => {
  const offers = (firstRun: boolean, mediaStorage: boolean) => offeredSources(firstRun, mediaStorage).some(([key]) => key === "csv");
  expect([offers(false, true), offers(false, false), offers(true, true)]).toEqual([true, false, false]);
  expect(offeredSources(true, true).length).toBe(Object.keys(IMPORT_SOURCES).length - 1);
});
