import { readFileSync } from "node:fs";

import { prisma } from "@tuti/db";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { z } from "zod";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { getWidgetSettings, textColorOn, updateWidgetSettings } from "./widget";

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp();
  project = await createProject(owner);
});

afterEach(() => vi.unstubAllEnvs());

const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const update = (input: z.input<typeof updateWidgetSettings.input>) =>
  call(updateWidgetSettings, team(), input);

const DEFAULTS = { label: "Feedback", color: null, position: "bottom-right", links: [], icon: "chat", iconImage: null, title: "", greeting: "", hidden: [], onPortal: true, popup: true, messages: false, updatedAt: expect.any(String) };

test("the launcher starts as the green chat bubble named Feedback, bottom right, without links; Home shows every part, in its own words", async () => {
  expect(await call(getWidgetSettings, team(), {})).toEqual(DEFAULTS);
});

test("the team sets the label, colour, corner and up to 5 https links; each change leaves the rest", async () => {
  const links = [
    { label: " Status ", url: " https://status.example.com " },
    { label: "Docs", url: "https://docs.example.com/start?from=widget" },
  ];
  // Its answer is from after a read before it (Settings → Widget's form keeps what a save left until the page's is later).
  await prisma.project.update({ where: { id: project.id }, data: { updatedAt: new Date("2020-01-01T00:00:00Z") } });
  const read = await call(getWidgetSettings, team(), {});
  const saved = await update({ label: "  Help & ideas ", color: "#5B21B6", position: "bottom-left", links });
  expect(saved.updatedAt > read.updatedAt).toBe(true);
  expect(saved).toEqual({
    label: "Help & ideas",
    color: "#5b21b6",
    position: "bottom-left",
    links: [
      { label: "Status", url: "https://status.example.com" },
      { label: "Docs", url: "https://docs.example.com/start?from=widget" },
    ],
    icon: "chat",
    iconImage: null,
    title: "",
    greeting: "",
    hidden: [],
    onPortal: true,
    popup: true,
    messages: false,
    updatedAt: saved.updatedAt,
  });
  expect(await update({ label: "Ideas" })).toMatchObject({ label: "Ideas", color: "#5b21b6", position: "bottom-left", links: [{ label: "Status" }, { label: "Docs" }] });
  // Picking the brand green (or null) is the default again, with its dark-mode shade.
  expect((await update({ color: "#12804a" })).color).toBeNull();
  expect((await update({ color: "#5b21b6" })).color).toBe("#5b21b6");
  expect((await update({ color: null })).color).toBeNull();
  expect((await update({ links: [] })).links).toEqual([]);
});

test("with the portal's accent colour set, that's the launcher's default: picking it keeps none of its own, so the launcher follows the accent", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#7c3aed" } });
  expect((await update({ color: "#7c3aed" })).color).toBeNull();
  // The brand green is then a colour of its own.
  expect((await update({ color: "#12804a" })).color).toBe("#12804a");
  // An accent too pale to stand out on a light page isn't the launcher's default: the brand green is.
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#fde047" } });
  await update({ color: "#5b21b6" });
  expect((await update({ color: "#12804a" })).color).toBeNull();
});

test("a colour the launcher has of its own stays its own once the accent becomes the same; null follows the accent", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#7c3aed", widgetColor: "#ea580c" } });
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#ea580c" } });
  expect((await update({ color: "#ea580c" })).color).toBe("#ea580c");
  // "Use the accent colour" (the form sends null): it follows the accent, though the colour is the same.
  expect((await update({ color: null })).color).toBeNull();
});

test("the brand green kept as the launcher's own colour while there was an accent is the default again once the accent goes", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#7c3aed", widgetColor: "#12804a" } });
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: null } });
  const { GET } = await import("@/app/api/widget/latest/route");
  const latest = (await (await GET(new Request(`http://tuti.localhost:3100/api/widget/latest?project=${project.slug}`))).json()) as { launcher: object };
  // Served as no colour: the loader's green, with its dark-mode shade.
  expect(latest.launcher).toMatchObject({ color: null, textColor: null });
});

test("settings are checked: https links only, lengths, at most 5 links, a real colour and corner", async () => {
  const refused = async (input: Parameters<typeof update>[0], message: string) =>
    expect(update(input)).rejects.toMatchObject({ status: 400, message });
  const link = (url: string, label = "Status") => [{ label, url }];
  await refused({ links: link("http://status.example.com") }, "Links need a full https:// address");
  await refused({ links: link("javascript:alert(1)") }, "Links need a full https:// address");
  await refused({ links: link("status.example.com") }, "Links need a full https:// address");
  await refused({ links: link(`https://example.com/${"a".repeat(500)}`) }, "Keep links under 500 characters");
  await refused({ links: link("https://status.example.com", " ") }, "Give each link a label");
  await refused({ links: link("https://status.example.com", "a".repeat(41)) }, "Keep link labels under 40 characters");
  await refused({ links: Array(6).fill({ label: "Status", url: "https://status.example.com" }) }, "Add up to 5 links");
  await refused({ label: "  " }, "Give the button a label");
  await refused({ label: "a".repeat(31) }, "Keep the label under 30 characters");
  await refused({ color: "red" }, "Pick a colour like #12804a");
  await refused({ color: "#12804a; display: none" }, "Pick a colour like #12804a");
  await refused({ position: "top-left" as "bottom-left" }, "Pick bottom-right or bottom-left");
  await refused({ icon: "rocket" as "chat" }, "Pick chat, help, megaphone, lightbulb, image");
  await refused({ icon: "image" }, "Upload an image for the icon");
  // Nothing was saved.
  expect(await call(getWidgetSettings, team(), {})).toEqual(DEFAULTS);
});

test("links stored some other way never reach the widget unless they're valid", async () => {
  await prisma.project.update({
    where: { id: project.id },
    data: { widgetLinks: [{ label: "Bad", url: "javascript:alert(1)" }], widgetPosition: "top", widgetIcon: "rocket" },
  });
  expect(await call(getWidgetSettings, team(), {})).toMatchObject({ position: "bottom-right", links: [], icon: "chat" });
});

test("button text is black or white, whichever reads better on the colour", () => {
  expect(textColorOn("#12804a")).toBe("#ffffff");
  expect(textColorOn("#5b21b6")).toBe("#ffffff");
  expect(textColorOn("#facc15")).toBe("#000000");
  expect(textColorOn("#ffffff")).toBe("#000000");
});

test("Home's heading and greeting (empty for the defaults) and the parts turned off; each change leaves the rest", async () => {
  expect(await update({ title: "  Questions about Acme? ", greeting: "Welcome 👋" })).toMatchObject({ title: "Questions about Acme?", greeting: "Welcome 👋", hidden: [] });
  // Turned off in any order, each once; stored in the panel's order.
  expect(await update({ hidden: ["whatsNew", "docs", "whatsNew"] })).toMatchObject({ title: "Questions about Acme?", hidden: ["docs", "whatsNew"] });
  expect(await update({ title: "", hidden: [] })).toMatchObject({ title: "", greeting: "Welcome 👋", hidden: [] });
  await expect(update({ title: "a".repeat(61) })).rejects.toMatchObject({ status: 400, message: "Keep the heading under 60 characters" });
  await expect(update({ greeting: "a".repeat(61) })).rejects.toMatchObject({ status: 400, message: "Keep the greeting under 60 characters" });
  await expect(update({ hidden: ["roadmap" as never] })).rejects.toMatchObject({ status: 400 });
});

test("the launcher shows on the project's own portal unless the team turns it off", async () => {
  expect(await call(getWidgetSettings, team(), {})).toMatchObject({ onPortal: true });
  expect(await update({ onPortal: false })).toMatchObject({ onPortal: false, label: "Feedback" });
  expect(await update({ label: "Help" })).toMatchObject({ onPortal: false });
  expect(await update({ onPortal: true })).toMatchObject({ onPortal: true });
});

test("a new announcement pops up by the launcher, on for a new project, until the team turns it off", async () => {
  expect(await call(getWidgetSettings, team(), {})).toMatchObject({ popup: true });
  expect(await update({ popup: false })).toMatchObject({ popup: false });
  expect(await update({ label: "Help" })).toMatchObject({ popup: false });
  expect(await update({ popup: true })).toMatchObject({ popup: true });
});

test("the migration turns the popup on for every project that had it off, as new ones start", async () => {
  const other = await createProject(await signUp());
  await prisma.project.updateMany({ where: { id: { in: [project.id, other.id] } }, data: { widgetPopup: false } });
  const sql = readFileSync(new URL("../../../../../packages/db/prisma/migrations/20261214090600_widget_popup_on_for_all/migration.sql", import.meta.url), "utf8");
  await prisma.$executeRawUnsafe(sql);
  const after = await prisma.project.findMany({ where: { id: { in: [project.id, other.id] } }, select: { widgetPopup: true } });
  expect(after).toEqual([{ widgetPopup: true }, { widgetPopup: true }]);
});

test("Messages is chat's one switch: on only where the support inbox is on and its tab shown; on turns both on, off hides the tab", async () => {
  const stored = () => prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { supportInbox: true, widgetHidden: true } });
  // Either half off reads off, so no project's chat opens by itself.
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true, widgetHidden: ["messages"] } });
  expect(await call(getWidgetSettings, team(), {})).toMatchObject({ messages: false, hidden: ["messages"] });
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: false, widgetHidden: [] } });
  expect(await call(getWidgetSettings, team(), {})).toMatchObject({ messages: false, hidden: [] });

  // On: both halves, over what `hidden` says of Messages; the other parts as sent. Where the server takes email, with the
  // project's support address too, as the inbox's switch gives it.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "support.example.com");
  expect(await update({ messages: true, hidden: ["messages", "whatsNew"] })).toMatchObject({ messages: true, hidden: ["whatsNew"] });
  expect(await stored()).toEqual({ supportInbox: true, widgetHidden: ["whatsNew"] });
  expect(await prisma.mailSubdomain.count({ where: { projectId: project.id } })).toBe(1);
  // Off: the tab hidden, the other parts kept, and the support inbox's email left on.
  expect(await update({ messages: false })).toMatchObject({ messages: false, hidden: ["messages", "whatsNew"] });
  expect(await stored()).toEqual({ supportInbox: true, widgetHidden: ["messages", "whatsNew"] });
  // Left out, a save leaves the support inbox as it is.
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: false } });
  expect(await update({ hidden: [] })).toMatchObject({ messages: false });
  expect(await stored()).toEqual({ supportInbox: false, widgetHidden: [] });
});
