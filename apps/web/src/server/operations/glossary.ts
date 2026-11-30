import { prisma } from "@tuti/db";
import { applyGlossaryChanges, type Glossary, type GlossaryChanges, type GlossaryPlan, glossaryRetranslation, lockProject, planGlossaryChanges, projectGlossary } from "@tuti/jobs";
import { aiEnabled, type AiModelListing, contentHash, creditsEnabled, creditsPerUsageDollar, LANGUAGE_CODES, listModels } from "@tuti/shared";
import { z } from "zod";

import { translationCost } from "@/lib/model-tiers";

import { aiModels } from "./ai-models";
import { defineOperation, OperationError } from "./define";

/** The glossary (docs/plan.md, Languages, L12): terms never translated, or translated one way per language. */

/** The most terms a glossary holds. */
export const MAX_GLOSSARY_TERMS = 500;
const MAX_TERM_LENGTH = 100;

const termOutput = z
  .object({
    term: z.string().describe("The term, as the team writes it").meta({ examples: ["Board"] }),
    keep: z.boolean().describe("Never translated, in any language").meta({ examples: [false] }),
    translations: z
      .record(z.string(), z.string())
      .describe("Its word in each language, by code; a language left out: the model decides")
      .meta({ examples: [{ de: "Board", fr: "Tableau" }] }),
  })
  .describe("A glossary term");

const glossaryOutput = z
  .object({
    terms: z.array(termOutput).describe("The terms, by term"),
    hash: z.string().describe("This version of the glossary: send it with glossary.update to save only over it").meta({ examples: ["3f2a9c1e"] }),
  })
  .describe("The glossary");

/** The glossary with its version's hash (of its terms in one order, whatever order they came in). */
export const withHash = (terms: Glossary) => ({
  terms,
  hash: contentHash(
    JSON.stringify(
      terms
        .map(({ term, keep, translations }) => [term, keep, Object.entries(translations).sort(([a], [b]) => (a < b ? -1 : 1))])
        .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    ),
  ),
});

export const getGlossary = defineOperation({
  name: "glossary.get",
  title: "Get the glossary",
  summary: "The glossary every translation follows: terms never translated, or translated one way per language.",
  method: "GET",
  path: "/glossary",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: glossaryOutput,
  run: async ({ projectId }) => withHash(await projectGlossary(projectId)),
});

const termInput = z.object({
  term: z.string().trim().min(1).max(MAX_TERM_LENGTH).describe("The term, as the team writes it").meta({ examples: ["Board"] }),
  keep: z.boolean().optional().describe("Never translated, in any language (its translations are left out)").meta({ examples: [false] }),
  translations: z
    .partialRecord(z.enum(LANGUAGE_CODES), z.string().trim().max(MAX_TERM_LENGTH))
    .optional()
    .describe("Its word in each language, by code; a language left out (or empty): the model decides")
    .meta({ examples: [{ de: "Board", fr: "Tableau" }] }),
});

export const updateGlossary = defineOperation({
  name: "glossary.update",
  title: "Update the glossary",
  summary:
    "Replace the glossary's terms. Versions kept up to date that use a changed term are translated again in the background (costs credits where they're on); in the others, the sections that use one are marked behind. With `dryRun`, only says how many.",
  method: "PATCH",
  path: "/glossary",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    terms: z.array(termInput).max(MAX_GLOSSARY_TERMS).describe(`Every term (up to ${MAX_GLOSSARY_TERMS}); one left out is removed`),
    hash: z
      .string()
      .optional()
      .describe("The glossary's hash as read (glossary.get): saved only if it's still that version, else refused (409), so a teammate's save isn't overwritten")
      .meta({ examples: ["3f2a9c1e"] }),
    dryRun: z.boolean().optional().describe("Save nothing: only count what saving would translate again and mark behind"),
  }),
  output: glossaryOutput
    .extend({
      terms: z.array(termOutput).describe("The terms, by term: as saved, or on a dry run as they would be"),
      hash: z
        .string()
        .describe("The saved glossary's version: after saving, the new one; on a dry run, the one it would save over. Send it with the next glossary.update")
        .meta({ examples: ["3f2a9c1e"] }),
      retranslating: z.number().int().describe("Versions kept up to date that use a changed term, translated again").meta({ examples: [3] }),
      behind: z.number().int().describe("Versions the team writes with sections marked behind for a changed term").meta({ examples: [1] }),
      cost: z
        .object({
          dollars: z.number().describe("At the translation model's prices").meta({ examples: [0.012] }),
          credits: z.number().nullable().describe("In credits, where AI is paid with them; else null").meta({ examples: [1.2] }),
        })
        .nullable()
        .describe("On a dry run, about what translating again costs (an estimate: the sections using a changed term at the model's prices); null when nothing is, or the prices aren't known"),
    })
    .describe("The glossary, and what saving it translates again or marks behind"),
  example: { terms: [{ term: "Acme", keep: true }, { term: "Board", translations: { de: "Board", fr: "Tableau" } }] },
  run: async ({ projectId }, { terms, hash, dryRun = false }) => {
    const seen = new Set<string>();
    for (const { term } of terms) {
      if (seen.has(term.toLowerCase())) {
        throw new OperationError(400, "invalid_input", `“${term}” is in the glossary twice`);
      }
      seen.add(term.toLowerCase());
    }
    // A kept term has no translations; empty words are the model's to decide.
    const after = terms.map(({ term, keep = false, translations = {} }) => ({
      term,
      keep,
      translations: keep ? {} : (Object.fromEntries(Object.entries(translations).filter(([, word]) => word)) as Record<string, string>),
    }));
    // What saving changes, worked out before the transaction (matching terms against every source's text): only locks, reads
    // and writes run in it. Planned against the glossary as it was read; saved under the project's lock only if it still is
    // (another save in between: planned again).
    let changes: GlossaryChanges | null = null;
    let planned: GlossaryPlan | null = null;
    // The saved glossary's version as the save found it (a dry run's answer: what saving over it takes).
    let stored = "";
    // What this save wrote, read back in its transaction: its answer, never a teammate's save after it.
    let written: Glossary = [];
    for (let tries = 0; !changes; tries++) {
      const before = await projectGlossary(projectId);
      const plan = await planGlossaryChanges(projectId, before, after);
      planned = plan;
      changes = await prisma.$transaction(
        async (tx) => {
          await lockProject(tx, projectId);
          const now = await projectGlossary(projectId, tx);
          stored = withHash(now).hash;
          // Saved over a glossary the caller never saw (a teammate's save since it read it): refused, its terms kept.
          if (hash !== undefined && withHash(now).hash !== hash) {
            throw new OperationError(409, "changed", "The glossary changed since you opened it. Reload to see it, then save again");
          }
          if (JSON.stringify(now) !== JSON.stringify(before)) {
            if (tries >= 2) throw new OperationError(409, "changed", "The glossary changed while saving. Try again");
            return null;
          }
          const applied = await applyGlossaryChanges(tx, plan, { dryRun });
          // Planned from sources that changed since (a publish, a version added): planned again.
          if (!applied) {
            if (tries >= 2) throw new OperationError(409, "changed", "The pages changed while saving. Try again");
            return null;
          }
          if (!dryRun) {
            await tx.glossaryTerm.deleteMany({ where: { projectId } });
            await tx.glossaryTerm.createMany({ data: after.map((term) => ({ projectId, ...term })) });
            written = await projectGlossary(projectId, tx);
          }
          return applied;
        },
        { timeout: 30_000 },
      );
    }
    if (!dryRun) {
      await changes.queue();
    }
    const cost = dryRun && changes.retranslated > 0 ? await retranslationCost(projectId, planned!) : null;
    return { ...(dryRun ? { terms: after.sort((a, b) => a.term.localeCompare(b.term)), hash: stored } : withHash(written)), retranslating: changes.retranslated, behind: changes.behind, cost };
  },
});

/** About what a glossary save's translating again costs (its sections' text at the translation model's prices), or null without AI or prices. */
async function retranslationCost(projectId: string, plan: GlossaryPlan) {
  if (!aiEnabled()) {
    return null;
  }
  const listed = await modelPrices();
  if (!listed) {
    return null;
  }
  const { versions, characters } = glossaryRetranslation(plan);
  const dollars = translationCost(versions, characters, listed.get((await aiModels(projectId, listed)).translation.used));
  return dollars === null ? null : { dollars, credits: creditsEnabled() ? dollars * creditsPerUsageDollar() : null };
}

/** How long the endpoint's prices are kept, and how long a Save waits for them (no cost shown past it). */
const PRICES_KEPT_MS = 10 * 60_000;
const PRICES_WAIT_MS = 2_000;
let prices: { at: number; models: Map<string, AiModelListing> } | null = null;

/**
 * The endpoint's models with their prices, for the estimate: kept a while (they rarely change), and never waited on past
 * PRICES_WAIT_MS, so a slow or unreachable endpoint shows no cost rather than holding the dialog. Null when not known.
 * ponytail: one process's copy; a shared cache if many processes ask often.
 */
async function modelPrices(): Promise<Map<string, AiModelListing> | null> {
  if (prices && Date.now() - prices.at < PRICES_KEPT_MS) {
    return prices.models;
  }
  const listing = listModels().then(
    (models) => (prices = { at: Date.now(), models: new Map(models.map((model) => [model.id, model])) }).models,
    () => null,
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), PRICES_WAIT_MS)));
  return Promise.race([listing, late]).finally(() => clearTimeout(timer));
}

/** Tests: the prices asked for again. */
export const forgetModelPrices = () => {
  prices = null;
};
