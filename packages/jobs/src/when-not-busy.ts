import { providerBusyFor, providerTurnedAway } from "@tuti/shared";

/** The requests a model's pages begin with: what one project's long pages asked at once when two were translated at a time. */
const START = 4;
/** How long pages ask a model for no more than it was left with after a refusal, before they try for one more. */
const HOLD_FOR_MS = 5 * 60_000;
/**
 * How long a model may refuse everything, with none of our requests under way, before its pages stop holding their places for
 * it: longer than a minute, as one that limits by the minute refuses everything till its next.
 */
const REFUSING_FOR_MS = 75_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One model's requests for pages under way in this process, and the most there may be. Nobody says what a provider takes, and
 * people wait for the same model (a customer's message, a reply), so pages find it out a request at a time: from START, one
 * more each time the last there was room for is answered; two thirds as many once one is refused, a page's or a customer's
 * message's (modelRefused), kept to `until`; then a share of one more each time, a whole one a round. `cuts`: how many
 * refusals did that, so requests refused together do it once. `line`: those waiting their turn, first come first out. `refusingSince`: its
 * first refusal since it last answered, or the end of the wait it named then.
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
  const requests = models.get(model) ?? { now: 0, most: START, until: 0, cuts: 0, line: [] };
  models.set(model, requests);
  return requests;
}

function cut(requests: Requests) {
  requests.most = Math.max(1, Math.floor((Math.min(requests.now, requests.most) * 2) / 3));
  requests.cuts++;
}

/**
 * The provider refused `model` a customer's message for now (429): its pages, where some are under way, leave it room. Not
 * again till those past what the last refusal left have ended.
 */
export function modelRefused(model: string) {
  const requests = models.get(model);
  if (requests && requests.now > 0) {
    if (requests.now <= requests.most) {
      cut(requests);
    }
    requests.until = Date.now() + HOLD_FOR_MS;
  }
}

/**
 * One of a run's requests to `model`, once there's room for it (Requests); refused because too much is asked at once (429),
 * asked again after the wait the provider names, or 2 seconds, twice as long each time up to a minute, and up to half as long
 * again, so those refused together don't come back together. The run's other requests, answered and paid for, are kept
 * meanwhile: failing the run would ask, and pay, for them again. While it refused one lately (`until`), not past `giveUpAt`;
 * nor for a model that refuses everything (REFUSING_FOR_MS), whose pages would hold up other projects' for nothing: then the
 * run fails, and is tried again later.
 */
export async function whenNotBusy(model: string, giveUpAt: number, ask: () => Promise<string>): Promise<string> {
  const requests = requestsOf(model);
  const givesUp = (at = Date.now()) =>
    (Date.now() < requests.until && at > giveUpAt) || (requests.now === 0 && requests.refusingSince !== undefined && Date.now() - requests.refusingSince > REFUSING_FOR_MS);
  let refused: unknown;
  for (let tries = 0; ; tries++) {
    const place = Symbol();
    // One refused goes before those not asked yet: its run may have been answered, and paid for, the rest.
    if (tries > 0) {
      requests.line.unshift(place);
    } else {
      requests.line.push(place);
    }
    try {
      while (requests.now >= Math.floor(requests.most) || requests.line[0] !== place) {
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
    const full = requests.now >= Math.floor(requests.most);
    try {
      const answer = await ask();
      requests.refusingSince = undefined;
      if (full && cuts === requests.cuts && Date.now() >= requests.until) {
        requests.most += cuts === 0 ? 1 : 1 / requests.most;
      }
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
        cut(requests);
      }
      requests.until = Date.now() + HOLD_FOR_MS;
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

/** The wait before a long run's request goes again where the provider names none, and the longest named one it waits for. */
const AGAIN_AFTER_MS = 2_000;
const AGAIN_WITHIN_MS = 60_000;

/**
 * One of a long run's model requests (Code changes, its docs agent, Verify), asked once more after a moment where the
 * provider turned it away (providerTurnedAway): the run fails with it otherwise, and the dozens of requests already answered
 * are asked, and paid for, again. Only for work nobody waits on. Refused with a wait past AGAIN_WITHIN_MS, or again, it
 * throws as it did; so it does once `signal`, the run's own time limit, has passed.
 */
export async function askedAgain<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    const after = providerBusyFor(error) ?? AGAIN_AFTER_MS;
    if (!providerTurnedAway(error) || after > AGAIN_WITHIN_MS) {
      throw error;
    }
    // Up to half as long again, so those refused together don't come back together.
    await wait(after * (1 + Math.random() / 2));
    signal?.throwIfAborted();
    return ask();
  }
}
