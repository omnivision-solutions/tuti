/** How long after the panel's page loaded what the server saw as it read it still holds: as long as a page asking its app is waited for. */
const JUST_LOADED_MS = 10_000;
let moved = false;

/**
 * The panel's pages may not be as its page first came any more: the customer's page gave it a token (trading it may set the
 * panel's reader cookie, whatever becomes of the trade), or its first answer has been acted on.
 */
export function pagesMoved() {
  moved = true;
}

/**
 * Whether the panel's pages are nobody's already, as the customer's page first says who's here: its page has just come
 * without the widget's reader cookie (`data-no-sign-in`, widget.frame's `cookie`), and no token since. Not whether there's a
 * cookie to clear now: another tab of the site may have set one meanwhile. Only that first answer (each of the panel's parts
 * asks, so it may come several times over): a later one, as back on Home, is also how the panel's pages are kept fresh.
 */
export function nobodyShown(): boolean {
  return !moved && performance.now() < JUST_LOADED_MS && document.querySelector("[data-no-sign-in]") !== null;
}
