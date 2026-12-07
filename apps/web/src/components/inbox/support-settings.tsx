"use client";

import { isLanguage, LANGUAGE_CODES, LANGUAGES } from "@tuti/shared/languages";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { useCustomizeForm } from "@/components/customize-shell";
import { Button } from "@/components/ui/button";
import { SettingRow } from "@/components/settings-card";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { nativeLanguageName } from "@/lib/language-name";

/** Turns the support inbox on or off. */
export function SupportInboxSwitch({ projectSlug, on }: { projectSlug: string; on: boolean }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [checked, setChecked] = useState(on);
  return (
    <SettingRow
      label="Messages in the widget"
      description="Users write to your team from the widget."
      info="Your users get a Messages tab in the widget to write to your team and see your replies there. Signed out, they leave their email first. “Ask a person” after an AI answer starts a conversation here too, so it's off while this is."
      htmlFor="support-inbox"
      inline
    >
      <Switch
        id="support-inbox"
        aria-describedby="support-inbox-description"
        checked={checked}
        disabled={pending}
        onChange={(event) => {
          const next = event.currentTarget.checked;
          setChecked(next);
          startTransition(async () => {
            try {
              await trpc.support.update.mutate({ project: projectSlug, inbox: next });
            } catch (error) {
              setChecked(!next);
              toast.error(errorMessage(error));
              return;
            }
            toast.success(next ? "Messages on" : "Messages off");
            router.refresh();
          });
        }}
      />
    </SettingRow>
  );
}

/**
 * Translate conversations and the team's language (docs/plan.md L22), each saved as it changes. Without AI on the server
 * the switch can't be turned on (only off), and says why; what it costs only where credits are on.
 */
export function TranslationSettings({
  projectSlug,
  translate,
  teamLanguage,
  ai,
  credits,
}: {
  projectSlug: string;
  translate: boolean;
  teamLanguage: string;
  ai: boolean;
  credits: boolean;
}) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [on, setOn] = useState(translate);
  const [language, setLanguage] = useState(teamLanguage);
  // A language set through the API that isn't offered here is still shown as it is.
  const languages = (LANGUAGE_CODES as readonly string[]).includes(language) ? LANGUAGE_CODES : [...LANGUAGE_CODES, language];
  // The portal's own names for its languages (as Settings → Languages shows them); Intl's only for one set through the API.
  const items = languages.map((code) => ({ value: code, label: isLanguage(code) ? LANGUAGES[code].native : nativeLanguageName(code) }));
  const save = (change: { translate?: boolean; teamLanguage?: string }, undo: () => void, done: string) =>
    startTransition(async () => {
      try {
        await trpc.support.update.mutate({ project: projectSlug, ...change });
      } catch (error) {
        undo();
        toast.error(errorMessage(error));
        return;
      }
      toast.success(done);
      router.refresh();
    });
  return (
    <>
      <SettingRow
        label="Translate conversations"
        description={
          ai
            ? "Read in your language, reply in theirs."
            : "Needs AI, which isn't set up on this server."
        }
        info={ai && credits && "Uses credits."}
        htmlFor="translate-conversations"
        inline
      >
        <Switch
          id="translate-conversations"
          aria-describedby="translate-conversations-description"
          checked={on}
          // Not disabled while saving, which would drop keyboard focus: it takes no second change until then.
          disabled={!ai && !on}
          aria-disabled={pending || undefined}
          onChange={(event) => {
            if (pending) {
              return;
            }
            const next = event.currentTarget.checked;
            setOn(next);
            save({ translate: next }, () => setOn(!next), next ? "Translation on" : "Translation off");
          }}
        />
      </SettingRow>
      <SettingRow label={<span id="team-language-label">Team language</span>} description="What your team reads and replies in." htmlFor="team-language" inline>
        <Select
          items={items}
          value={language}
          // Read-only while saving rather than disabled, so focus stays on it.
          readOnly={pending}
          onValueChange={(next) => {
            if (typeof next !== "string" || next === language) {
              return;
            }
            const previous = language;
            setLanguage(next);
            save({ teamLanguage: next }, () => setLanguage(previous), "Team language saved");
          }}
        >
          <SelectTrigger id="team-language" className="w-32 @min-[20rem]/settings:w-40" aria-labelledby="team-language-label" aria-describedby="team-language-description">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
    </>
  );
}

/** Gives the project its support email address (it's its for good). */
export function GetSupportAddressButton({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      focusableWhenDisabled
      onClick={() =>
        startTransition(async () => {
          try {
            await trpc.support.update.mutate({ project: projectSlug, email: true });
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          // The address takes the button's place.
          router.refresh();
        })
      }
    >
      Get a support address
    </Button>
  );
}

/** Settings → Inbox → AI replies: a project's instructions for drafts alone, from before drafts followed AI answers' (shortened or emptied, never added to), saved by the page's "Save changes". */
export function DraftInstructionsForm({ projectSlug, instructions }: { projectSlug: string; instructions: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const { state, pending, form } = useCustomizeForm({
    save: async (_prev, formData) => {
      try {
        // A form sends a textarea's line breaks as CRLF: stored as the box shows and counts them.
        await trpc.support.update.mutate({ project: projectSlug, draftInstructions: String(formData.get("instructions") ?? "").replace(/\r\n/g, "\n") });
      } catch (error) {
        const said = errorMessage(error);
        toast.error(said);
        return { error: said };
      }
      toast.success("Instructions saved");
      router.refresh();
      return {};
    },
  });
  return (
    <form {...form}>
      <Field data-invalid={state.error ? true : undefined}>
        <FieldLabel htmlFor="draft-instructions">Instructions for drafts</FieldLabel>
        <Textarea
          id="draft-instructions"
          name="instructions"
          defaultValue={instructions}
          // Read-only while saving: an edit made then wouldn't be in what's saved. Not disabled, which would drop focus.
          readOnly={pending}
          maxLength={2000}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? "draft-instructions-note draft-instructions-error" : "draft-instructions-note"}
        />
        <FieldDescription id="draft-instructions-note">Only in drafts. Shorten or empty them; new instructions go in AI answers.</FieldDescription>
        {state.error && <FieldError id="draft-instructions-error">{state.error}</FieldError>}
      </Field>
    </form>
  );
}
