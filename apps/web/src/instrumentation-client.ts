/** Before a failed request is sent again: Safari cancels one sent at once along with the first. */
const AGAIN_MS = 100;
/** Then how often, and until how long after the page was last told it's being left: Safari refuses them till the next page answers. */
const LEAVING_AGAIN_MS = 500;
const LEAVING_MS = 10_000;

const send = window.fetch;

/** When the page was last told it's being left. It may stay: a download, or a leave called off. */
let left = -Infinity;
const onLeave = () => {
  left = performance.now();
};
/** The router's requests under way: `beforeunload` is listened for only then, as browsers may keep a page that listens out of their back/forward cache. */
let underWay = 0;
// With none under way, this tells one that begins as the page is already being left (a live change). Not in older browsers.
window.navigation?.addEventListener("navigate", ({ destination }) => {
  if (!destination.sameDocument) {
    onLeave();
  }
});

/**
 * The router's requests for a page (a refresh, a link inside the app), sent again when they fail. As someone leaves (a link
 * out, a reload, even a download), Firefox and Safari cancel them before `pagehide`, and Next answers a failed one by
 * loading the current page again: in place of where the person was going. One that really fails (offline, the server
 * restarting) fails again, and Next does as it always did.
 */
async function sendAgain(input: RequestInfo | URL, init: RequestInit) {
  underWay++;
  window.addEventListener("beforeunload", onLeave);
  try {
    for (let first = true; ; first = false) {
      try {
        return await send(input, init);
      } catch (error) {
        // Once whether or not the page was told: for a link to another site, Safari cancels before it is.
        if (init.signal?.aborted || (!first && performance.now() - left > LEAVING_MS)) {
          throw error;
        }
      }
      await new Promise((resolve) => {
        setTimeout(resolve, first ? AGAIN_MS : LEAVING_AGAIN_MS);
        // No longer wanted: sent at once, which fails.
        init.signal?.addEventListener("abort", resolve, { once: true });
      });
    }
  } finally {
    if (--underWay === 0) {
      window.removeEventListener("beforeunload", onLeave);
    }
  }
}

window.fetch = async (input, init) => {
  if (!init || (init.method ?? "GET") !== "GET") {
    return send(input, init);
  }
  const headers = new Headers(init.headers);
  // Next's own, for a page's server components: not one fetched ahead, whose failure loads nothing.
  return headers.has("rsc") && !headers.has("next-router-prefetch") ? sendAgain(input, init) : send(input, init);
};

// Nothing to export: with this TypeScript takes the file as a module, its names its own.
export {};
