import { beforeEach, describe, expect, it, vi } from "vitest";

import { cached, cacheGeneration, conversationKey, forgetCached, forgetProjects, inboxKey, keep, keptConversation, keptList, keptProjects, keptViews, MOST_BYTES, MOST_KEPT, projectsKey, startCache, viewsKey } from "./offline";

// The phone's store, kept across a relaunch (`vi.resetModules`), and a clear that can fail.
const disk = vi.hoisted(() => ({ items: new Map<string, string>(), clearFails: false }));
vi.mock("expo-sqlite/kv-store", () => {
  class SQLiteStorage {
    getItemSync = (key: string) => disk.items.get(key) ?? null;
    setItemSync = (key: string, value: string) => void disk.items.set(key, value);
    removeItemSync = (key: string) => disk.items.delete(key);
    getAllKeysSync = () => [...disk.items.keys()];
    clearSync = () => {
      if (disk.clearFails) {
        throw new Error("disk I/O error");
      }
      disk.items.clear();
      return true;
    };
  }
  return { SQLiteStorage };
});
vi.mock("expo-crypto", () => ({ randomUUID: () => "made-up" }));

const session = { server: "https://tuti.example.com", project: "acme" };
const OWNER = "owner-1";

// Signed in: the cache started for this session.
beforeEach(() => {
  disk.clearFails = false;
  startCache(OWNER);
});

describe("what's kept to read offline", () => {
  it("keeps each list and conversation by server, project and what it is, with when", () => {
    keep(inboxKey(session, "open"), { rows: [1] }, cacheGeneration(), OWNER, 1_000);
    keep(conversationKey(session, 12), { subject: "Hi" }, cacheGeneration(), OWNER, 2_000);
    expect(cached(inboxKey(session, "open"), OWNER)).toEqual({ at: 1_000, data: { rows: [1] } });
    expect(cached(inboxKey({ ...session, project: "kite" }, "open"), OWNER)).toBeNull();
    expect(cached(conversationKey(session, 12), OWNER)).toEqual({ at: 2_000, data: { subject: "Hi" } });
  });

  it("keeps the latest written, up to its most, and nothing too big", () => {
    for (let n = 0; n <= MOST_KEPT; n++) {
      keep(conversationKey(session, n), { n }, cacheGeneration(), OWNER);
    }
    // Written again: the latest, so it stays.
    keep(conversationKey(session, 0), { n: 0 }, cacheGeneration(), OWNER);
    keep(conversationKey(session, MOST_KEPT + 1), { n: MOST_KEPT + 1 }, cacheGeneration(), OWNER);
    expect(cached(conversationKey(session, 0), OWNER)).not.toBeNull();
    expect(cached(conversationKey(session, 1), OWNER)).toBeNull();
    expect(cached(conversationKey(session, 2), OWNER)).toBeNull();
    expect(cached(conversationKey(session, 3), OWNER)).not.toBeNull();

    keep(conversationKey(session, 999), { body: "x".repeat(MOST_BYTES) }, cacheGeneration(), OWNER);
    expect(cached(conversationKey(session, 999), OWNER)).toBeNull();
  });

  it("never pushes the projects or a project's counts out for lists and conversations", () => {
    keep(projectsKey(session), [{ slug: "acme" }], cacheGeneration(), OWNER);
    keep(viewsKey(session), [{ view: "open", count: 4 }], cacheGeneration(), OWNER);
    for (let n = 0; n <= MOST_KEPT; n++) {
      keep(conversationKey(session, n), { n }, cacheGeneration(), OWNER);
    }
    expect(cached(projectsKey(session), OWNER)).not.toBeNull();
    expect(cached(viewsKey(session), OWNER)).not.toBeNull();
    expect(cached(conversationKey(session, 0), OWNER)).toBeNull();
  });

  it("forgets everything, and drops what a load that started before then brings", () => {
    keep(inboxKey(session, "open"), { rows: [1] }, cacheGeneration(), OWNER);
    const started = cacheGeneration();
    forgetCached();
    expect(cached(inboxKey(session, "open"), OWNER)).toBeNull();
    // Signed in again meanwhile: the load from before still writes nothing.
    startCache(OWNER);
    keep(inboxKey(session, "mine"), { rows: [2] }, started, OWNER);
    expect(cached(inboxKey(session, "mine"), OWNER)).toBeNull();
  });

  it("forgets only the projects that aren't theirs any more, and what a load of one on its way brings", () => {
    const kite = { ...session, project: "kite" };
    for (const one of [session, kite]) {
      keep(inboxKey(one, "open"), { rows: [] }, cacheGeneration(), OWNER);
      keep(viewsKey(one), [], cacheGeneration(), OWNER);
      keep(conversationKey(one, 12), {}, cacheGeneration(), OWNER);
    }
    keep(projectsKey(session), [], cacheGeneration(), OWNER);
    const started = cacheGeneration();
    // Another session's answer, late: not its copies to delete.
    forgetProjects({ ...session, owner: "owner-2" }, () => true);
    expect(cached(inboxKey(kite, "open"), OWNER)).not.toBeNull();

    forgetProjects({ ...session, owner: OWNER }, (project) => project === "kite");
    keep(conversationKey(kite, 13), {}, started, OWNER);
    const left = (one: typeof session) => [inboxKey(one, "open"), viewsKey(one), conversationKey(one, 12), conversationKey(one, 13)].map((key) => cached(key, OWNER) !== null);
    expect(left(kite)).toEqual([false, false, false, false]);
    expect(left(session)).toEqual([true, true, true, false]);
    expect(cached(projectsKey(session), OWNER)).not.toBeNull();
  });

  it("keeps nothing of a load on its way when the project shown was refused, though nothing of it was kept; another load goes on", () => {
    const mine = { ...session, owner: OWNER };
    let started = cacheGeneration();
    forgetProjects(mine, (project) => project === "acme");
    keep(conversationKey(session, 12), {}, started, OWNER);
    expect(cached(conversationKey(session, 12), OWNER)).toBeNull();
    // The projects' own answer, with nothing gone.
    started = cacheGeneration();
    forgetProjects(mine, () => false);
    keep(conversationKey(session, 12), {}, started, OWNER);
    expect(cached(conversationKey(session, 12), OWNER)).not.toBeNull();
  });

  it("gives a screen no copy it couldn't draw, kept by another version of the app", () => {
    const mine = { ...session, owner: OWNER };
    const row = { number: 1, user: { name: "Maya" }, lastMessageAt: "2026-11-25T09:00:00.000Z" };
    const lists: [unknown, boolean][] = [[{ rows: [row] }, true], [{ rows: [{ ...row, user: undefined }] }, false], [{ rows: [{ ...row, assignee: "Olive" }] }, false], [[row], false], [null, false]];
    for (const [data, drawn] of lists) {
      keep(inboxKey(session, "open"), data, cacheGeneration(), OWNER);
      expect([data, keptList(mine, "open") !== null]).toEqual([data, drawn]);
    }
    const message = { body: "Hi", createdAt: "2026-11-25T09:00:00.000Z", attachments: [] };
    const conversations: [unknown, boolean][] = [[{ user: {}, messages: [message] }, true], [{ user: {}, messages: [{ ...message, attachments: undefined }] }, false], [{ messages: [message] }, false], [{ user: {} }, false]];
    for (const [data, drawn] of conversations) {
      keep(conversationKey(session, 12), data, cacheGeneration(), OWNER);
      expect([data, keptConversation(mine, 12) !== null]).toEqual([data, drawn]);
    }
    keep(viewsKey(session), { views: [] }, cacheGeneration(), OWNER);
    expect(keptViews(mine)).toBeNull();
    // Nor that they're on no project, which only the server can say.
    const projects: [unknown, boolean][] = [[[{ slug: "acme", name: "Acme" }], true], [[{ slug: "acme" }], false], [[], false]];
    for (const [data, drawn] of projects) {
      keep(projectsKey(session), data, cacheGeneration(), OWNER);
      expect([data, keptProjects(mine) !== null]).toEqual([data, drawn]);
    }
  });

  it("reads and writes only for the session that owns it: not another's, nor one from before owners", () => {
    keep(inboxKey(session, "open"), { rows: [1] }, cacheGeneration(), OWNER);
    expect(cached(inboxKey(session, "open"), OWNER)?.data).toEqual({ rows: [1] });
    expect(cached(inboxKey(session, "open"), "owner-2")).toBeNull();
    expect(cached(inboxKey(session, "open"), undefined)).toBeNull();

    keep(inboxKey(session, "open"), { rows: [2] }, cacheGeneration(), "owner-2");
    keep(inboxKey(session, "open"), { rows: [3] }, cacheGeneration(), undefined);
    expect(cached(inboxKey(session, "open"), OWNER)?.data).toEqual({ rows: [1] });
  });

  it("reads nothing for a sign-in whose clear failed, after a relaunch too, till a sign-in's clear succeeds", async () => {
    keep(inboxKey(session, "open"), { rows: ["the last account's"] }, cacheGeneration(), OWNER);
    disk.clearFails = true;
    const next = startCache("owner-2");
    expect(cached(inboxKey(session, "open"), next)).toBeNull();

    // The app starts again, the store as it was.
    vi.resetModules();
    const relaunched = await import("./offline");
    expect(relaunched.cached(inboxKey(session, "open"), next)).toBeNull();

    disk.clearFails = false;
    const later = relaunched.startCache("owner-3");
    expect(relaunched.cached(inboxKey(session, "open"), later)).toBeNull();
    relaunched.keep(inboxKey(session, "open"), { rows: ["mine"] }, relaunched.cacheGeneration(), later);
    expect(relaunched.cached(inboxKey(session, "open"), later)?.data).toEqual({ rows: ["mine"] });
  });
});
