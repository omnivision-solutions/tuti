/**
 * Turns at a steady rate: each call resolves when its turn comes, one every 1/perSecond() seconds, in the order asked.
 * Callers that share one pacer share its rate. `clock` is a running clock in milliseconds (not the server's time, which
 * can be set back or forward); `wait` waits that many.
 */
export function pacer(
  perSecond: () => number,
  clock: () => number = () => performance.now(),
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  let next = 0;
  return async () => {
    const now = clock();
    const at = Math.max(now, next);
    next = at + 1000 / perSecond();
    if (at > now) {
      await wait(at - now);
    }
  };
}
