/** How long after the panel's page loaded what the server saw as it read it still holds: as long as a page asking its app is waited for. */
const JUST_LOADED_MS = 10_000;
let tokenCame = false;

/** The customer's page gave the panel a token: trading it may set the panel's reader cookie, whatever becomes of the trade. */
export function heardToken() {
  tokenCame = true;
}

/**
 * Whether the panel's pages are nobody's already: its page has just come without the widget's reader cookie
 * (`data-no-sign-in`, widget.frame's `cookie`), and no token since. Not whether there's a cookie to clear now: another tab
 * of the site may have set one meanwhile.
 */
export function nobodyShown(): boolean {
  return !tokenCame && performance.now() < JUST_LOADED_MS && document.querySelector("[data-no-sign-in]") !== null;
}
