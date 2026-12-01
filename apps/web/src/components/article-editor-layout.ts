import { cn } from "cn";

/**
 * The article editor's frame, shared by the article in its default language (docs/[slug]/page.tsx) and its versions in
 * other languages (language-version.tsx), so switching language changes the words and nothing else: the same top bar
 * groups, toolbar, language row and text column, at the same places and sizes.
 */

/** Around the page (and the tools card beside it): ArticleTools' own, for a version too, which has no tools card. */
export const EDITOR_LAYOUT = "docs-editor-layout flex gap-2 min-w-0 h-full flex-1";

/** The page's card: the top bar, the toolbar, the language row and the text, set as the help center sets it. */
export const EDITOR_PAGE = cn(
  "docs-editor-page [&_.article-text_p]:relative [&_.article-text_blockquote]:relative [&_.article-text_blockquote]:rounded-[10px]",
  "[&_.article-text_blockquote]:border-0 [&_.article-text_blockquote]:bg-soft [&_.article-text_blockquote]:py-3",
  "[&_.article-text_blockquote]:pr-4 [&_.article-text_blockquote]:pl-10 [&_.article-text_blockquote]:text-soft-foreground",
  "[&_.article-text_blockquote]:text-[14px] [&_.article-text_blockquote]:before:absolute [&_.article-text_blockquote]:before:left-3",
  "[&_.article-text_blockquote]:before:top-3.5 [&_.article-text_blockquote]:before:text-primary",
  "[&_.article-text_blockquote]:before:content-['i'] [&_.article-text_blockquote]:before:flex [&_.article-text_blockquote]:before:size-3.5 [&_.article-text_blockquote]:before:items-center [&_.article-text_blockquote]:before:justify-center [&_.article-text_blockquote]:before:rounded-full [&_.article-text_blockquote]:before:border [&_.article-text_blockquote]:before:border-current [&_.article-text_blockquote]:before:font-mono [&_.article-text_blockquote]:before:text-xs [&_.article-text_blockquote]:before:leading-none @container/editor flex flex-col flex-1 min-w-0 overflow-hidden [--docs-pad:0px]",
  "@max-[61rem]/app:[&_.docs-article-form]:px-7 @max-[61rem]/app:[&_.docs-article-form]:max-w-[min(43rem,_calc(100%_-_56px))]",
  "max-sm:[&_.docs-article-form]:p-[20px_23px_48px] max-sm:[&_.docs-article-form]:max-w-[calc(100%_-_46px)]",
  "[&_.article-text]:text-[15.5px] [&_.article-text]:leading-[1.7]",
  "[&_.article-text]:gap-3.5 [&_.article-text_h2]:text-[21px] [&_.article-text_h2]:mt-3 [&_.article-text_h2]:leading-[1.3]",
  "[&_.article-text_h3]:text-[19px] [&_.article-text_h3]:mt-3 [&_.article-text_li_+_li]:mt-1 max-sm:[&_.article-text]:text-[15px]",
  "max-sm:[&_.article-text]:leading-[1.7] max-sm:[&_.article-text_h2]:text-[21px] max-sm:[&_.article-text_h2]:mt-3 min-w-0 min-h-0",
  "rounded-2xl bg-card ring-1 ring-border",
);

/** The top bar's state group (badge, date, Open): it gives way as the pane narrows, Save, Publish and More actions staying. */
export const EDITOR_STATE = cn(
  "docs-editor-state mr-2 flex min-w-0 items-center gap-3 text-xs whitespace-nowrap text-muted-foreground [&_[data-slot='badge']]:text-xs",
  // The row never wraps: as the editor's pane narrows (the window, the tree's width, the tools beside it), the date
  // and Open go (Open is in More actions), then the badge (Publish says it's a draft); changes keep their
  // controls, so Save, Publish and More actions stay in the pane.
  "@max-[52rem]/editor:[&>:not([data-slot=badge],[data-slot=popover-trigger],#article-state-tools)]:hidden @max-[30rem]/editor:[&>:not(#article-state-tools)]:hidden",
);

/** The top bar's Open link. */
export const EDITOR_OPEN = "docs-live-link inline-flex gap-1.5 items-center text-muted-foreground text-[13px] whitespace-nowrap [&:hover]:text-primary";

/** The top bar's buttons: Save, Publish, More actions. */
export const EDITOR_ACTIONS = cn(
  "docs-editor-actions flex items-center gap-1.5 shrink-0",
  "[&_.docs-article-save]:text-muted-foreground [&_.docs-article-save]:bg-transparent",
  "[&_.docs-article-save]:shadow-none [&_.docs-article-save]:ring-0 [&_.docs-article-save]:border-[transparent] [&_.docs-article-save]:p-[0_3px]",
  "[&_.docs-article-save]:text-[13px]",
);

/** The formatting toolbar's slot (`#article-toolbar`): the text's editor puts its tools in it. */
export const EDITOR_TOOLBAR = cn(
  "docs-format-row flex items-center gap-2.5 shrink-0 min-h-12 p-[5px_18px] border-b border-border bg-card z-15",
  "[&_>_[aria-label='Formatting']]:flex-nowrap [&_>_[aria-label='Formatting']]:min-w-0 [&_>_[aria-label='Formatting']]:overflow-x-auto",
  "[&_>_[aria-label='Formatting']]:[scrollbar-width:none] [&_[data-slot='button']]:min-w-7.25 [&_[data-slot='button']]:h-7.5",
  "[&_[data-slot='button']]:text-muted-foreground [&_svg]:w-4 [&_svg]:h-4 @max-[77rem]/app:px-3 @max-[77rem]/app:gap-1 @max-[77rem]/app:[&_[aria-label='Quote']]:hidden",
  "@max-[77rem]/app:[&_button[aria-label='Code']]:hidden @max-[77rem]/app:[&_button[aria-label='Table']]:hidden max-sm:px-2.5 max-sm:gap-0.75 max-sm:min-h-11",
  "max-sm:[&_>_[aria-label='Formatting']]:gap-0 max-sm:[&_[data-slot='button']]:min-w-6.25 max-sm:[&_[data-slot='button']]:h-7",
  "max-sm:[&_[data-slot='button']]:p-0 max-sm:[&_svg]:w-3.75 max-sm:[&_svg]:h-3.75 max-sm:[&_.docs-toolbar-separator]:mx-0.5",
  "max-sm:[&_[aria-label='Quote']]:hidden max-sm:[&_button[aria-label='Code']]:hidden max-sm:[&_button[aria-label='Table']]:hidden",
  "[&_[data-slot='button']:has(svg:only-child)]:w-7.25 [&_[data-slot='button']:has(svg:only-child)]:px-0",
  "max-sm:[&_[data-slot='button']:has(svg:only-child)]:w-6.25",
);

/** What scrolls under the toolbar and language row: the text column. */
export const EDITOR_SCROLL = "docs-editor-scroll overflow-auto min-h-0 flex-1 [scrollbar-width:thin] [scroll-padding-top:24px]";

/** The text column: 46rem for an article with sections (as the help center sets it beside "On this page"), else 43rem. */
export const editorColumn = (wide: boolean) =>
  cn(
    "docs-article-form w-full m-[0_auto] p-[32px_36px_56px] box-content pt-7 [&_>_[data-slot='field-group']]:gap-4",
    wide ? "max-w-[min(46rem,calc(100%_-_72px))]" : "max-w-[min(43rem,calc(100%_-_72px))]",
  );

/** The title, written as it's published (add BARE_TITLE). */
export const EDITOR_TITLE = "resize-none text-3xl leading-tight font-semibold [field-sizing:content] placeholder:text-muted-foreground/70 sm:text-[2.25rem]";
