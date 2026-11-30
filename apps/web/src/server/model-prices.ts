import { type AiModelListing, listModels } from "@tuti/shared";

/** How long the endpoint's prices are kept, and how long an estimate waits for them (none past it). */
const PRICES_KEPT_MS = 10 * 60_000;
const PRICES_WAIT_MS = 2_000;
let prices: { at: number; models: Map<string, AiModelListing> } | null = null;

/**
 * The endpoint's models with their prices, for estimates (the glossary's confirm dialog): kept a while (they rarely
 * change), and never waited on past PRICES_WAIT_MS, so a slow or unreachable endpoint shows no cost rather than holding the
 * dialog. Null when not known.
 * ponytail: one process's copy; a shared cache if many processes ask often.
 */
export async function modelPrices(): Promise<Map<string, AiModelListing> | null> {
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
