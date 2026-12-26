import { providerBusyFor } from "@tuti/shared";

/** How long pages' translations leave a model room after a refusal, before they ask it for as much as they like again. */
const ROOM_FOR_MS = 5 * 60_000;
/**
 * How long a model may refuse everything, with none of our requests under way, before its pages stop holding their places for
 * it: longer than a minute, as one that limits by the minute refuses everything till its next.
 */
const REFUSING_FOR_MS = 75_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One model's requests for pages under way in this process, and the most there may be until `until`: a third of what there
 * was when it last refused one, so what people wait for on the same model (a customer's message, an answer) isn't refused
 * for them (at half, a third of those still were). `cuts`: how many so far, so requests refused together make one. `line`:
 * those waiting their turn, first come first out. `refusingSince`: its first refusal since it last answered, or
 * the end of the wait it named then.
 */
type Requests = { now: number; most: number; until: number; cuts: number; line: symbol[]; refusingSince?: number };
/** By model, as the provider's limits are: a project whose own model refuses never holds up the others'. */
const models = new Map<string, Requests>();

function requestsOf(model: string): Requests {
  for (const [name, { now, line, until }] of models) {
    if (now === 0 && line.length === 0 && Date.now() >= until) {
      models.delete(name);
    }
  }
  const requests = models.get(model) ?? { now: 0, most: 0, until: 0, cuts: 0, line: [] };
  models.set(model, requests);
  return requests;
}

/**
 * One of a run's requests to `model`, once there's room for it (Requests); refused because too much is asked at once (429),
 * asked again after the wait the provider names, or 2 seconds, twice as long each time up to a minute, and up to half as long
 * again, so those refused together don't come back together. The run's other requests, answered and paid for, are kept
 * meanwhile: failing the run would ask, and pay, for them again. Not past `giveUpAt`, nor for a model that refuses
 * everything (REFUSING_FOR_MS), whose pages would hold up other projects' for nothing: then the run fails, and is tried again
 * later.
 */
export async function whenNotBusy(model: string, giveUpAt: number, ask: () => Promise<string>): Promise<string> {
  const requests = requestsOf(model);
  const givesUp = (at = Date.now()) =>
    at > giveUpAt || (requests.now === 0 && requests.refusingSince !== undefined && Date.now() - requests.refusingSince > REFUSING_FOR_MS);
  let refused: unknown;
  for (let tries = 0; ; tries++) {
    const place = Symbol();
    requests.line.push(place);
    try {
      while (Date.now() < requests.until && (requests.now >= requests.most || requests.line[0] !== place)) {
        await wait(250);
        // Room that comes too late isn't taken.
        if (givesUp()) {
          throw refused ?? new Error("The provider takes no more requests for now");
        }
      }
    } finally {
      requests.line.splice(requests.line.indexOf(place), 1);
    }
    requests.now++;
    const { cuts } = requests;
    try {
      const answer = await ask();
      requests.refusingSince = undefined;
      return answer;
    } catch (error) {
      const busyFor = providerBusyFor(error);
      if (busyFor === undefined) {
        // Not a refusal: its count starts again.
        requests.refusingSince = undefined;
        throw error;
      }
      refused = error;
      if (cuts === requests.cuts) {
        requests.most = Math.max(1, Math.floor(requests.now / 3));
        requests.cuts++;
      }
      requests.until = Date.now() + ROOM_FOR_MS;
      requests.refusingSince ??= Date.now() + (busyFor ?? 0);
    } finally {
      requests.now--;
    }
    // (A named wait of 0 grows too, from a quarter of a second.)
    const busyFor = providerBusyFor(refused);
    const ms = (busyFor || Math.min((busyFor === 0 ? 250 : 2_000) * 2 ** tries, 60_000)) * (1 + Math.random() / 2);
    if (givesUp(Date.now() + ms)) {
      throw refused;
    }
    await wait(ms);
  }
}
