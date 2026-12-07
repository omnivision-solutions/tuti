import { prisma } from "@tuti/db";
import {
  AI_GROUP_NAMES,
  AI_GROUPS,
  AI_LEVELS,
  type AiGroup,
  type AiLevel,
  type AiModelListing,
  type AiRole,
  codeChangesEnabled,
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

import { type AiModels, aiModels, overCap } from "./ai-models";
import { defineOperation } from "./define";

const level = z.enum(AI_LEVELS);

const setting = z.object({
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
});

/**
 * Settings → Tuti AI → General's AI level (AiModelSetting, lib/ai-model-setting.ts), page-shaped (internal): the project's
 * one level (docs/plan.md, ST22) with its upgrade prompts, and each group's setting, which Custom shows. The endpoint's
 * models are listed once for all of them.
 */
export const getAiModelSetting = defineOperation({
  name: "aiModels.setting",
  title: "Get the AI level setting",
  summary: "What Settings' AI level shows: the project's one level, and each group of roles' level, models and the models to pick from.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  // ponytail: the upgrade prompts and the endpoint's model list are typed by run (lib/ai-model-setting.ts), not spelled out here.
  output: z.object({ level: setting.omit({ group: true }).extend({ group: z.null() }), groups: z.record(z.string(), setting) }),
  run: async ({ projectId }) => {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, slug: true, plan: true } });
    const plan = project.plan as PlanKey;
    const listing = await loadListing(project.id);
    const groups = Object.fromEntries(
      await Promise.all(AI_GROUP_NAMES.map(async (group) => [group, await aiModelSetting({ ...project, plan }, group, ROLE_LABELS[group] as never, listing)] as const)),
    ) as Record<AiGroup, AiModelSettingProps>;
    // The level shown is the one of the groups this server has (Code changes' only where it can run): a hidden group left on
    // another level doesn't make it Custom while every row shown matches. The one saved counts every group, so then it
    // differs from the one shown, and choosing that level saves it, putting the hidden group on it too.
    const shown = AI_GROUP_NAMES.filter((group) => group !== "code_changes" || codeChangesEnabled());
    const same = (groupNames: AiGroup[], of: "level" | "used"): AiLevel => {
      const [first, ...rest] = groupNames.map((group) => listing.models.levels[group][of]);
      return rest.every((each) => each === first) ? first! : "custom";
    };
    const one = { level: same(AI_GROUP_NAMES, "level"), used: same(shown, "used"), shownLevel: same(shown, "level") };
    // Custom is any mix of the groups' levels, never saved as the one level: it opens the groups' rows, whose levels need
    // what Best needs (Pro), so it asks for that; a group's own Custom asks for picking models' plan.
    const offered = offeredLevels().filter((each) => overCap(each, modelMaxPrice() === null ? null : listing.byId) === null);
    return {
      level: {
        projectSlug: project.slug,
        group: null,
        saved: one.level,
        used: one.used,
        levels: AI_LEVELS.filter((each) => offered.includes(each) || each === one.used).map((each) => ({
          level: each,
          name: LEVEL_NAMES[each],
          upgrade: planAllowsLevel(plan, each === "custom" ? "best" : each) ? null : levelUpgrade(each === "custom" ? "best" : each, project.slug),
        })),
        summary: "",
        notice: one.shownLevel === one.used ? null : `${LEVEL_NAMES[one.shownLevel]} isn't available on this ${offered.includes(one.shownLevel) ? "plan" : "server"}.`,
        roles: [],
        listed: [],
        creditsPerDollar: null,
      } satisfies AiModelSettingProps,
      groups,
    };
  },
});

/** `listed`: those a project may pick, one array for every group, so a page showing them all sends it once. */
type Listing = { listed: AiModelListing[]; byId: Map<string, AiModelListing>; models: AiModels };

/** The endpoint's models (none when it can't be asked) and the project's, worked out once for every group's setting. */
async function loadListing(projectId: string): Promise<Listing> {
  const all = await listModels().catch((error: unknown) => {
    log.warn("Listing the AI models failed", { projectId, error });
    return [];
  });
  const byId = new Map(all.map((model) => [model.id, model]));
  return { listed: all.filter(withinModelCap), byId, models: await aiModels(projectId, byId) };
}

/**
 * `labels`: what the page calls each of the group's roles ("Drafts"), in the group's order. For owners and admins (settings
 * pages). `known`: the endpoint's and the project's models, where the caller has them for several groups.
 */
export async function aiModelSetting<G extends AiGroup>(
  project: { id: string; slug: string; plan: PlanKey },
  group: G,
  labels: Record<(typeof AI_GROUPS)[G][number], string>,
  known?: Listing,
): Promise<AiModelSettingProps> {
  const { listed, byId, models } = known ?? (await loadListing(project.id));
  const { level: saved, used } = models.levels[group];
  // What the server has, on any plan: the levels it offers whose models are within its price cap (as aiModels works out `available`).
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
    listed,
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
