// The home page's own scripts. Converted from the page's design (page.tsx).

/** In the head, before the first paint: marks the page as one that can move, so nothing is hidden where it can't. */
export const BEFORE_PAINT = `if ("IntersectionObserver" in window && matchMedia("(prefers-reduced-motion: no-preference)").matches) document.documentElement.classList.add("js-motion");`;

/** At the end of the page: starts each moving picture when it is seen, and brings each section in once. */
export const MOTION = `/* Animated visuals (the kit, Visuals): each [data-play] waits at its start, then plays once when a third of it is
   in view. Later animated visuals reuse this: give them data-play. Without this script, they play on load. */
if ("IntersectionObserver" in window) {
  var playWhenSeen = new IntersectionObserver(function (entries) {
    // The first report comes at once, however little shows: wait for the third.
    entries.forEach(function (e) { if (e.isIntersecting && e.intersectionRatio >= 0.3) { e.target.dataset.play = "run"; playWhenSeen.unobserve(e.target); } });
  }, { threshold: 0.33 });
  document.querySelectorAll("[data-play]").forEach(function (el) { el.dataset.play = "wait"; playWhenSeen.observe(el); });
}

if (document.documentElement.classList.contains("js-motion")) {
  // Include everything passed on a fast scroll, a restored position or an anchor jump.
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in");
      reveal.unobserve(entry.target);
    }
  }, { rootMargin: "10000% 0px 32px" });
  document.querySelectorAll("section:not(#hero) [data-reveal], [data-reveal-row] > *")
    .forEach(item => reveal.observe(item));

  // Give the hero one frame in its initial state before starting the transitions.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelectorAll("#hero [data-reveal]").forEach(item => item.classList.add("in"));
  }));
}`;
