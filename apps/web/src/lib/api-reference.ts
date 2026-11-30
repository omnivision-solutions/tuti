/** A spec over the size an API reference reads (OPENAPI_MAX_BYTES), in the words the operations and the app's dialog both use. */
export const SPEC_TOO_LARGE = "This file is over 5 MB, the most an API reference reads.";

/**
 * The spec's words' languages on a reference page, for their `lang` (langOf): the texts translated whole into the address's
 * language (`language`), and the team's, which the rest is in (partly translated text included: a block not yet translated
 * is the team's).
 */
export type SpecWords = { translated: string[]; language: string | undefined; team: string | undefined };

/** A spec text's language on its page: the address's where it's translated whole, else the team's. */
export const langOf = (words: SpecWords, text: string | undefined) => (text !== undefined && translatedSet(words).has(text) ? words.language : words.team);

/** A page's translated texts as a set, made once per page (a large spec has thousands, each looked up). */
const sets = new WeakMap<SpecWords, Set<string>>();
function translatedSet(words: SpecWords) {
  let set = sets.get(words);
  if (!set) sets.set(words, (set = new Set(words.translated)));
  return set;
}
