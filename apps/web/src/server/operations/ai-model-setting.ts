import { prisma } from "@tuti/db";
import {
  AI_GROUP_NAMES,
  AI_GROUPS,
  AI_LEVELS,
  type AiGroup,
  type AiLevel,
  type AiRole,
  creditsEnabled,
  creditsPerUsageDollar,
  listModels,
  log,
  modelMaxPrice,
  offeredLevels,
  planAllowsLevel,
  type PlanKey,
  roleNeedsTools,
  withinModelCap,
} from "@tuti/shared";
import { z } from "zod";

import { type AiModelSettingProps, LEVEL_NAMES, ROLE_LABELS } from "@/lib/ai-model-setting";
import { type UpgradePrompt, upgradePrompt } from "@/lib/upgrade-prompt";

import { aiModels, overCap } from "./ai-models";
import { defineOperation } from "./define";

const level = z.enum(AI_LEVELS);

/**
 * A settings page's "AI model" setting for one group of roles (AiModelSetting, lib/ai-model-setting.ts), page-shaped
 * (internal): the levels and their upgrade prompts, the models in use, and the endpoint's models to pick from.
 */
export const getAiModelSetting = defineOperation({
  name: "aiModels.setting",
  title: "Get an AI model setting",
  summary: "What a settings page's AI model setting shows for one group of roles: the level saved and in use, each role's model, and the models to pick from.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({ group: z.enum(AI_GROUP_NAMES as [string, ...string[]]) }),
  // ponytail: the upgrade prompts and the endpoint's model list are typed by run (lib/ai-model-setting.ts), not spelled out here.
  output: z.object({
    projectSlug: z.string(),
    group: z.string(),
    saved: level,
    used: level,
    levels: z.array(z.object({ level, name: z.string(), upgrade: z.unknown() })),
    summary: z.string(),
    notice: z.string().nullable(),
    roles: z.array(z.object({ role: z.string(), label: z.string(), model: z.string(), default: z.string(), used: z.string(), agent: z.boolean() })),
    listed: z.array(z.unknown()),
    creditsPerDollar: z.number().nullable(),
  }),
  run: async ({ projectId }, { group }) => {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, slug: true, plan: true } });
    const key = group as keyof typeof ROLE_LABELS;
    // The group's own labels (ROLE_LABELS is keyed by group, which TypeScript can't follow through a variable key).
    return aiModelSetting({ ...project, plan: project.plan as PlanKey }, key, ROLE_LABELS[key] as never);
  },
});

/** `labels`: what the page calls each of the group's roles ("Drafts"), in the group's order. For owners and admins (settings pages). */
export async function aiModelSetting<G extends AiGroup>(project: { id: string; slug: string; plan: PlanKey }, group: G, labels: Record<(typeof AI_GROUPS)[G][number], string>): Promise<AiModelSettingProps> {
  const all = await listModels().catch((error: unknown) => {
    log.warn("Listing the AI models failed", { projectId: project.id, error });
    return [];
  });
  const byId = new Map(all.map((model) => [model.id, model]));
  const models = await aiModels(project.id, byId);
  const { level: saved, used } = models.levels[group];
  // What this server has, on any plan: the levels it offers whose models are within its price cap (as aiModels works out `available`).
  const offered = offeredLevels().filter((level) => overCap(level, modelMaxPrice() === null ? null : byId) === null);
  // The endpoint's names start with the provider ("Anthropic: Claude Sonnet 5.5"); a model it doesn't list goes by its id.
  const name = (id: string) => (id === "off" ? "Off" : (byId.get(id)?.name.replace(/^[^:]+: /, "") ?? id));
  const roles = (AI_GROUPS[group] as readonly AiRole[]).map((role) => ({ role, label: (labels as Record<AiRole, string>)[role] }));
  return {
    projectSlug: project.slug,
    group,
    saved,
    used,
    // What the server has, with the upgrade prompt on those the plan lacks, and the one in use whatever happened to it since.
    levels: AI_LEVELS.filter((level) => offered.includes(level) || level === used).map((level) => ({
      level,
      name: LEVEL_NAMES[level],
      upgrade: planAllowsLevel(project.plan, level) ? null : levelUpgrade(level, project.slug),
    })),
    summary: roles.map(({ role, label }) => `${label} ${name(models[role].used)}`).join(" · "),
    notice: saved === used ? null : `${LEVEL_NAMES[saved]} isn't available on this ${offered.includes(saved) ? "plan" : "server"}.`,
    roles: roles.map(({ role, label }) => ({ role, label, model: models[role].model ?? "", default: models[role].default, used: models[role].used, agent: roleNeedsTools(role) })),
    listed: all.filter(withinModelCap),
    creditsPerDollar: creditsEnabled() ? creditsPerUsageDollar() : null,
  };
}

/** The upgrade prompt for a level: Custom comes with Advanced tuning's feature, and is named for what it does here (as levelNeeded). */
function levelUpgrade(level: AiLevel, projectSlug: string): UpgradePrompt {
  if (level !== "custom") {
    return upgradePrompt("aiLevels", projectSlug, true);
  }
  const prompt = upgradePrompt("aiTuning", projectSlug, true);
  return { ...prompt, title: prompt.title.replace(/^Advanced tuning/, "Picking your own AI models") };
}
