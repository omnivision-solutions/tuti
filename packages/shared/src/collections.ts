import { z } from "zod";

/** The most text an article may have (its plain text, from its content): articles' saves are refused past it, and imports keep none longer. */
export const MAX_ARTICLE_LENGTH = 50_000;
/** The most text a changelog entry may have (its plain text): saves are refused past it, and imports keep none longer. */
export const MAX_ENTRY_LENGTH = 20_000;
/** The most text one message in a conversation may have: the widget refuses longer, and inbound email is cut to it. */
export const MAX_MESSAGE_LENGTH = 10_000;

/** A docs collection's name, as collections.create takes it: and so what a new article's place can make (see draftPlace). */
export const collectionName = z.string().trim().min(1, "Name is required").max(60);
