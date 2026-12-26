import { providerBusyFor } from "@tuti/shared";

/** How long pages' translations leave a provider room after a refusal, before they ask for as much as they like again. */
const ROOM_FOR_MS = 5 * 60_000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The pages' requests under way in this process, and the most there may be until `until`: a third of what there was when the
 * provider last refused one, so what people wait for on the same model (a customer's message, an answer) isn't refused for
 * them (at half, a third of those still were). `cuts`: how many so far, so requests refused together make one. `line`: those
 * waiting their turn, first come first out.
 * ponytail: one for every model and project; one per model if projects' models come to differ much.
 */
const requests = { now: 0, most: 0, until: 0, cuts: 0, line: [] as symbol[] };

/**
 * One of a run's requests, once there's room for it (`requests`); refused because too much is asked at once (429), asked again
 * after the wait the provider names, or 2 seconds, twice as long each time up to a minute, and up to half as long again, so
 * those refused together don't come back together. The run's other requests, answered and paid for, are kept meanwhile:
 * failing the run would ask, and pay, for them again. Not past `giveUpAt`: then the run fails, and is tried again later.
 */
export async function whenNotBusy(giveUpAt: number, ask: () => Promise<string>): Promise<string> {
  let refused: unknown;
  for (let tries = 0; ; tries++) {
    const place = Symbol();
    requests.line.push(place);
    try {
      while (Date.now() < requests.until && (requests.now >= requests.most || requests.line[0] !== place)) {
        if (Date.now() > giveUpAt) {
          throw refused ?? new Error("The provider takes no more requests for now");
        }
        await wait(250);
      }
    } finally {
      requests.line.splice(requests.line.indexOf(place), 1);
    }
    requests.now++;
    const { cuts } = requests;
    try {
      return await ask();
    } catch (error) {
      const busyFor = providerBusyFor(error);
      if (busyFor === undefined) {
        throw error;
      }
      refused = error;
      if (cuts === requests.cuts) {
        requests.most = Math.max(1, Math.floor(requests.now / 3));
        requests.cuts++;
      }
      requests.until = Date.now() + ROOM_FOR_MS;
    } finally {
      requests.now--;
    }
    const ms = Math.max(providerBusyFor(refused) ?? Math.min(2_000 * 2 ** tries, 60_000), 250 * 2 ** tries) * (1 + Math.random() / 2);
    if (Date.now() + ms > giveUpAt) {
      throw refused;
    }
    await wait(ms);
  }
}
