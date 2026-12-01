"use client";

import { SettingsIcon } from "lucide-react";
import { startTransition, useActionState, useContext, useState } from "react";
import { toast } from "sonner";

import { useArticleEditorSaves } from "@/components/article-editor-saves";
import { ToolsContext } from "@/components/article-tools";
import { CollectionSelect } from "@/components/collection-select";
import { CopyField } from "@/components/copy-button";
import { type ArticlePlace, PlaceFields, useArticleEditor } from "@/components/docs";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { type GroupOption, type ReadAccessDraft, WhoCanRead } from "@/components/who-can-read";
import { embedNote, type Listing, LISTING_DESCRIPTIONS, LISTING_LABELS, LISTINGS } from "@/lib/article-listing";
import { keepingFields } from "@/lib/forms";
import type { Access, WithoutAccess } from "@/lib/read-access";
import type { FormState } from "@/server/form-state";

/** A checkbox with its label and a line under it, like "Show the updated date". */
function Toggle({
  name,
  checked,
  onChange,
  label,
  description,
}: {
  /** None when it isn't the form's (it's sent by another). */
  name?: string;
  checked: boolean;
  /** Controlled when given; otherwise `checked` is where it starts. */
  onChange?: (checked: boolean) => void;
  label: string;
  description: string;
}) {
  return (
    <label className="flex items-start gap-2">
      <input
        type="checkbox"
        name={name}
        className="mt-1 size-4 shrink-0 accent-primary"
        {...(onChange ? { checked, onChange: (event) => onChange(event.target.checked) } : { defaultChecked: checked })}
      />
      <span className="text-sm font-medium">
        {label}
        <span className="block font-normal text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

/** The article's collection and "Show the updated date", as fields of the form they're in (PlaceFields; `loaded`: only what's changed from it). */
function Place({
  place,
  loaded,
  onChange,
  published,
}: {
  place: ArticlePlace;
  loaded?: ArticlePlace;
  onChange: (place: ArticlePlace) => void;
  published?: boolean;
}) {
  const { collections } = useArticleEditor();
  const items = [{ value: null, label: "No collection" }, ...collections.map((c) => ({ value: c.slug, label: c.name }))];
  return (
    <FieldGroup>
      <PlaceFields place={place} loaded={loaded} />
      <Field>
        <FieldLabel id="article-collection-label">Collection</FieldLabel>
        <CollectionSelect
          items={items}
          value={place.collection}
          onChange={(collection) => onChange({ ...place, collection })}
          labelledBy="article-collection-label"
          describedBy={published ? "article-collection-description" : undefined}
        />
        {published && (
          <FieldDescription id="article-collection-description">A new collection goes live when you publish the changes.</FieldDescription>
        )}
      </Field>
      <Toggle
        checked={place.showUpdatedDate}
        onChange={(showUpdatedDate) => onChange({ ...place, showUpdatedDate })}
        label="Show the updated date"
        description="Under its heading: when you last published changes to it. None shows until you do."
      />
    </FieldGroup>
  );
}

/** A new article's place: its form's "Save draft" sends it (ArticleForm), as nothing's saved yet. */
function NewPlace() {
  const { place, setPlace } = useArticleEditor();
  return <Place place={place} onChange={setPlace} />;
}

/**
 * The article editor's Settings, a panel from the top bar: its collection and "Show the updated
 * date", then, once it's saved, who can read it, where it's listed, and its address and what search
 * engines and docs search get. A saved article's are saved by the panel's "Save changes", apart from
 * its title and text: on a published one a new collection waits for "Publish changes" (as the
 * article's Save would keep it), the rest changes at once. A new article's go with its first save.
 */
export function ArticleSettings({ saved, inline = false }: { saved?: Saved; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const tools = useContext(ToolsContext);
  const close = () => tools?.select(null);
  if (inline && saved) return <SavedSettings {...saved} inline onSaved={close} />;
  return (
    // A panel from the right, beside the article (which stays as it was underneath).
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="ghost" />}>
        <SettingsIcon aria-hidden />
        <span>Settings</span>
      </SheetTrigger>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        {saved ? (
          <SavedSettings {...saved} onSaved={() => setOpen(false)} />
        ) : (
          <>
            <SheetHeader className="border-b">
              <SheetTitle>Article settings</SheetTitle>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <NewPlace />
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** A saved article's settings that save in its panel. */
type Saved = {
  projectSlug: string;
  article: {
    /** Its ID (`a_…`), for embeds and the API. */
    id: string;
    slug: string;
    published: boolean;
    /** Its collection as saved last (its unpublished changes', if it has some). */
    collection: string | null;
    showUpdatedDate: boolean;
    listing: Listing;
    access: Access;
    /** Its groups' keys (with access "groups"). */
    groups: string[];
    /** "People without access". */
    noAccess: WithoutAccess;
    customSlug: boolean;
    description: string;
    keywords: string[];
    noindex: boolean;
  };
  /** The project's groups, for "Who can read". */
  groups: GroupOption[];
  /** "Who can read"'s first choice: what it inherits from, what that lets read, and what it shows the rest. */
  inherit: { label: string; description: string; shows: "lock" | "hide" };
  /** Its page on the portal, for "Preview as a reader" (published only). */
  preview?: string;
};

/** Kept above the tools' card/sheet switch until an explicit close or a successful save. */
export type ArticleSettingsDraft = {
  listing: Listing;
  customSlug: boolean;
  slug: string;
  loaded: ArticlePlace;
  place: ArticlePlace;
  visibility: ReadAccessDraft;
  description: string;
  keywords: string;
  noindex: boolean;
};

/** A saved article's panel (explicitly closed and opened again: as saved, not as left). */
function SavedSettings({
  projectSlug,
  article,
  groups,
  inherit,
  preview,
  onSaved,
  inline = false,
}: Saved & { onSaved: () => void; inline?: boolean }) {
  // Through tRPC in the page's save queue, behind the tree's moves and the rest (useArticleEditorSaves).
  const saves = useArticleEditorSaves(projectSlug);
  const [state, action, pending] = useActionState<FormState, FormData>(async (_prev, formData) => {
    const result = await saves.saveSettings(article.slug, formData);
    if (!result.error) {
      // Closed with the refresh it saved with (in this transition); moved, the new address opens without it (closing it
      // here would go back to the old one, whose page is gone).
      if (!result.moved) {
        startTransition(onSaved);
      }
      toast.success("Settings saved");
    }
    return { error: result.error };
  }, {});
  const tools = useContext(ToolsContext);
  const [ownDraft, setOwnDraft] = useState<ArticleSettingsDraft>(() => {
    if (inline && tools?.settingsDraft) return tools.settingsDraft;
    // As the panel opened: send only place changes, so someone else's newer move stays.
    const loaded = { collection: article.collection, showUpdatedDate: article.showUpdatedDate };
    return {
      listing: article.listing, customSlug: article.customSlug, slug: article.slug,
      loaded, place: loaded,
      visibility: { access: article.access, groups: article.groups, noAccess: article.noAccess },
      description: article.description, keywords: article.keywords.join(", "), noindex: article.noindex,
    };
  });
  const draft = inline && tools ? tools.settingsDraft ?? ownDraft : ownDraft;
  const setDraft = (next: ArticleSettingsDraft) => {
    setOwnDraft(next);
    if (inline && tools) tools.setSettingsDraft(next);
  };

  return (
    <form {...keepingFields(action)} className="flex min-h-0 flex-1 flex-col">
      {!inline && (
        <SheetHeader className="border-b">
          <SheetTitle>Article settings</SheetTitle>
        </SheetHeader>
      )}
      <FieldGroup className={inline ? "gap-5" : "min-h-0 flex-1 overflow-y-auto p-4"}>
        <Place place={draft.place} loaded={draft.loaded} onChange={(place) => setDraft({ ...draft, place })} published={article.published} />
        <FieldSeparator />
        <WhoCanRead
          id="article-access"
          projectSlug={projectSlug}
          groups={groups}
          inherit={inherit}
          defaultAccess={article.access}
          defaultGroups={article.groups}
          defaultNoAccess={article.noAccess}
          control={{ value: draft.visibility, onChange: (visibility) => setDraft({ ...draft, visibility }) }}
          preview={preview}
        />
        <Field>
          <FieldLabel id="article-listing-label">Listed in</FieldLabel>
          <Select name="listing" items={LISTING_LABELS} value={draft.listing} onValueChange={(value) => setDraft({ ...draft, listing: value as Listing })}>
            <SelectTrigger className="w-full" aria-labelledby="article-listing-label" aria-describedby="article-listing-description">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LISTINGS.map((value) => (
                <SelectItem key={value} value={value}>
                  {LISTING_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription id="article-listing-description">{LISTING_DESCRIPTIONS[draft.listing]}</FieldDescription>
        </Field>
        <FieldSet>
          <FieldLegend>Search</FieldLegend>
          <FieldGroup>
            <Field>
              <Toggle
                name="customSlug"
                checked={draft.customSlug}
                onChange={(customSlug) => setDraft({ ...draft, customSlug })}
                label="Custom slug"
                // Published, its address stays when the box is unticked: said in its label, so it's read out too.
                description={`Set the end of the URL instead of using the title.${article.published && !draft.customSlug ? " Its address stays as it is; links to it keep working." : ""}`}
              />
              {draft.customSlug && (
                <Input
                  name="newSlug"
                  aria-label="Slug"
                  value={draft.slug}
                  onChange={(event) => setDraft({ ...draft, slug: event.target.value })}
                  placeholder="getting-started"
                  required
                  autoComplete="off"
                  pattern="[a-z0-9]+(-[a-z0-9]+)*"
                  title="Lowercase letters, digits and hyphens"
                  aria-invalid={state.error ? true : undefined}
                  aria-describedby={state.error ? "article-settings-error" : undefined}
                />
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="article-description">Search description</FieldLabel>
              <Textarea
                id="article-description"
                name="description"
                rows={2}
                maxLength={300}
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                placeholder="Search results use the text when left empty"
                aria-describedby="article-description-hint"
              />
              <FieldDescription id="article-description-hint">Shows under the title, in search results and in link previews.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="article-keywords">Keywords</FieldLabel>
              <Textarea
                id="article-keywords"
                name="keywords"
                rows={2}
                value={draft.keywords}
                onChange={(event) => setDraft({ ...draft, keywords: event.target.value })}
                placeholder="Separate terms with commas"
                aria-describedby="article-keywords-hint"
              />
              <FieldDescription id="article-keywords-hint">Terms a customer might search for when they need this article.</FieldDescription>
            </Field>
            <Toggle
              name="noindex"
              checked={draft.noindex}
              onChange={(noindex) => setDraft({ ...draft, noindex })}
              label="Block search indexing"
              description="Asks search engines not to list this article."
            />
          </FieldGroup>
        </FieldSet>
        <FieldSet>
          <FieldLegend>Embed</FieldLegend>
          <FieldDescription>
            Open this article in the widget from your app. Its ID never changes, so links keep working if you rename it.
            {embedNote(article.published, article.listing)}
          </FieldDescription>
          <CopyField label="Article ID" value={article.id} name="article ID" />
          <CopyField label="Help button" value={`<button type="button" data-tuti-article="${article.id}">Help</button>`} name="help button" />
        </FieldSet>
        {state.error && <FieldError id="article-settings-error">{state.error}</FieldError>}
      </FieldGroup>
      <div className="mt-5 flex items-center justify-between gap-2 border-t pt-4">
        <p className="text-sm text-muted-foreground">Applies to this article.</p>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
