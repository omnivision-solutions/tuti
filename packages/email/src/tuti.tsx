import { cardBlocks, tutiColors } from "./layout";

/** The card's blocks in Tuti's own emails (to a team): layout.tsx's, in the home page's colours. */
export const tutiBlocks = cardBlocks(tutiColors);
export const { Eyebrow, Title, Paragraph, Note, FooterLink } = tutiBlocks;
