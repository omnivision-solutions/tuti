"use server";

import { prisma } from "@tuti/db";
import { refresh } from "next/cache";

import type { FormState } from "./form-state";
import { getOwnerProject } from "./membership";
import { getAccountSession } from "./session";

/** Turns code changes (merged pull requests read and analysed by the AI provider) on or off for the project. */
export async function setCodeChangeAnalysis(projectSlug: string, on: boolean): Promise<{ error?: string }> {
  // Autopilot's settings are the owners' (Settings → AI → Autopilot).
  const project = await getOwnerProject(projectSlug);
  if (!project) {
    return { error: "Only project owners can change Autopilot's settings" };
  }
  await prisma.project.update({ where: { id: project.id }, data: { analyseCodeChanges: on === true } });
  refresh();
  return {};
}

/** Lets Tuti apply a code change's "links" proposals by itself when it's very sure (only links: nothing users see). */
export async function setAutoApplyLinks(projectSlug: string, on: boolean): Promise<{ error?: string }> {
  // Autopilot's settings are the owners' (Settings → AI → Autopilot).
  const project = await getOwnerProject(projectSlug);
  if (!project) {
    return { error: "Only project owners can change Autopilot's settings" };
  }
  await prisma.project.update({ where: { id: project.id }, data: { autoApplyLinks: on === true } });
  refresh();
  return {};
}

const AUTOPILOT_SWITCHES = {
  drafts: "autopilotDrafts",
  articleEdits: "autopilotArticleEdits",
  progress: "autopilotProgress",
  complete: "autopilotComplete",
} as const;

/** Settings → Autopilot (owners): one of what it does by itself, saved as its switch is flipped. */
export async function setAutopilotSwitch(projectSlug: string, name: keyof typeof AUTOPILOT_SWITCHES, on: boolean): Promise<{ error?: string }> {
  const project = await getOwnerProject(projectSlug);
  if (!project) {
    return { error: "Only project owners can change Autopilot's settings" };
  }
  if (!Object.hasOwn(AUTOPILOT_SWITCHES, name)) {
    return { error: "No such setting" };
  }
  await prisma.project.update({ where: { id: project.id }, data: { [AUTOPILOT_SWITCHES[name]]: on === true } });
  refresh();
  return {};
}

/**
 * Settings → Autopilot (owners): what always waits for someone (how sure, how many people a post
 * reaches, how often an article is read), and the hold. (Its switches save as they're flipped.)
 */
export async function saveAutopilotSettings(projectSlug: string, _state: FormState, formData: FormData): Promise<FormState> {
  const project = await getOwnerProject(projectSlug);
  if (!project) {
    return { error: "Only project owners can change Autopilot's settings" };
  }
  // Missing or blank isn't 0 (Number("") is): a request without the hold mustn't save none.
  const whole = (name: string, min: number, max: number) => {
    const raw = formData.get(name);
    const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
    return Number.isInteger(value) && value >= min && value <= max ? value : null;
  };
  const minSure = whole("minSure", 50, 100);
  const maxReach = whole("maxReach", 1, 100_000);
  const maxViews = whole("maxViews", 1, 10_000_000);
  const holdHours = whole("holdHours", 0, 24 * 14);
  if (minSure === null || maxReach === null || maxViews === null || holdHours === null) {
    return { error: "How sure is 50 to 100%, people and views at least 1, and the hold 0 to 336 hours (two weeks)" };
  }
  await prisma.project.update({
    where: { id: project.id },
    data: {
      autopilotMinSure: minSure,
      autopilotMaxReach: maxReach,
      autopilotMaxViews: maxViews,
      autopilotHoldHours: holdHours,
    },
  });
  refresh();
  return {};
}

/**
 * Settings → Autopilot → Who's told (owners): owners always are; admins too when ticked (`admins`), and
 * the team members picked (`told`, their user ids).
 */
export async function saveAutopilotRecipients(projectSlug: string, _state: FormState, formData: FormData): Promise<FormState> {
  const project = await getOwnerProject(projectSlug);
  if (!project) {
    return { error: "Only project owners can change Autopilot's settings" };
  }
  const told = formData.getAll("told").map(String);
  await prisma.$transaction([
    prisma.project.update({ where: { id: project.id }, data: { autopilotTellAdmins: formData.get("admins") === "on" } }),
    prisma.teamMember.updateMany({ where: { projectId: project.id }, data: { autopilotTold: false } }),
    prisma.teamMember.updateMany({ where: { projectId: project.id, userId: { in: told } }, data: { autopilotTold: true } }),
  ]);
  refresh();
  return {};
}

/**
 * Account → Autopilot's email: as each change is analysed, a daily digest (in the morning of `timeZone`,
 * the one their browser reports), or off (owners still hear what goes out by itself).
 */
export async function setAutopilotEmails(choice: string, timeZone?: string): Promise<FormState> {
  const session = await getAccountSession();
  if (!session) {
    return { error: "Sign in first" };
  }
  if (choice !== "AS_THEY_HAPPEN" && choice !== "DIGEST" && choice !== "OFF") {
    return { error: "Pick when you hear from Autopilot" };
  }
  const known = (zone: unknown): zone is string => {
    try {
      return typeof zone === "string" && zone.length <= 100 && Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
    } catch {
      return false;
    }
  };
  if (choice === "DIGEST" && !known(timeZone)) {
    return { error: "Your browser didn't say which time zone you're in" };
  }
  await prisma.user.update({ where: { id: session.user.id }, data: { autopilotEmails: choice, ...(choice === "DIGEST" && { autopilotTimeZone: timeZone }) } });
  refresh();
  return {};
}
