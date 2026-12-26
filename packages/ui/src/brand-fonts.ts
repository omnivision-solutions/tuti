import { baseFonts } from "./base-fonts";
import { textFonts } from "./text-fonts";

/** Every brand font's CSS variable, for the marketing site's root `<html>` (globals.css reads them). */
export const brandFonts = `${textFonts} ${baseFonts}`;
