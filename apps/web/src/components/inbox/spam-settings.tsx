"use client";

import { MoreHorizontalIcon } from "lucide-react";
import { type ReactNode, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { useCustomizeForm } from "@/components/customize-shell";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { keepingFields } from "@/lib/forms";
import { parseFrom } from "@/lib/email-from";
import {
  describeSpamRule,
  isGroupRule,
  SPAM_RULE_AUDIENCES,
  SPAM_RULE_FIELD_KEYS,
  SPAM_RULE_FIELDS,
  SPAM_RULE_MATCHER_KEYS,
  SPAM_RULE_MATCHERS,
  type SpamRuleAudience,
  type SpamRuleField,
  type SpamRuleMatcher,
  spamRuleKey,
  spamRuleValue,
} from "@/lib/spam-rules";
import type { FormState } from "@/server/form-state";
import type { InputOf } from "@/server/operations/define";
import type { SpamRuleRow, SpamSettings as Settings, updateSpamSettings } from "@/server/operations/spam";

/** The screen's saves, one queue for all of them (useInOrder). */
type InOrder = ReturnType<typeof useInOrder>;

/**
 * Saves a change to the spam filter (spam.update) and refreshes the page, whose rules and list are what's saved; a
 * refusal as `{ error }`, the server's words. In the screen's one queue: some changes undo others (taking an address
 * off the allowed list removes a rule blocking it), so they land in the order made.
 */
function useSpamUpdate(projectSlug: string, inOrder: InOrder) {
  const trpc = useTRPCClient();
  const router = useRouter();
  return async (input: Omit<InputOf<typeof updateSpamSettings>, "project">): Promise<FormState> => {
    try {
      await inOrder(() => trpc.spam.update.mutate({ project: projectSlug, ...input }));
    } catch (error) {
      return { error: errorMessage(error) };
    }
    router.refresh();
    return {};
  };
}

/** What Try a message says: the filter's verdict, or why it couldn't try. */
type SpamTry = { error?: string; spam?: boolean; why?: string };

const SENDER = "kim@acme.example or acme.example";
const aboutSender = (entry: string) => (entry.includes("@") ? null : "and its subdomains");
/** An address or a domain as the lists keep it: lowercase, and "@acme.example" the domain. */
const asSender = (entry: string) => entry.trim().toLowerCase().replace(/^@/, "");

/** What the value field suggests for each field. */
const PLACEHOLDERS: Record<SpamRuleField, string> = {
  sender_domain: "spam.example",
  sender_address: "kim@spam.example",
  sender_name: "Facebook Support",
  subject: "Your page will be disabled",
  body: "facebook admin",
  subject_or_body: "facebook admin",
  sent_to: "sales@acme.example",
  in_group: "",
};

/**
 * Settings → Spam (docs/plan.md, Inbox automation, W2 and W2b): the spam filter's block rules, its allowed list (shown
 * only while it has entries), the AI spam check's guidance, and Try a message (a dialog). The rules and the
 * list save as they're changed (see spam.update); the guidance with the page's "Save changes".
 */
export function SpamSettings({
  projectSlug,
  settings,
  maxValue,
  maxGuidance,
  supportAddress,
  groups,
}: {
  projectSlug: string;
  settings: Settings;
  /** The project's reader groups, key to name, for "User in group". */
  groups: Record<string, string>;
  maxValue: number;
  maxGuidance: number;
  /** Try a message's To to start with: the team's own address once email forwarded from it has come, else the project's support address. */
  supportAddress: string;
}) {
  // Decided once per visit: removing the last entry leaves the card, with its empty line and the keyboard's focus in it.
  const [showAllowed] = useState(settings.allowed.length > 0);
  const inOrder = useInOrder();
  const update = useSpamUpdate(projectSlug, inOrder);
  return (
    <>
      <BlockRules projectSlug={projectSlug} rules={settings.rules} groups={groups} maxValue={maxValue} inOrder={inOrder} />
      {/* Not offered for new entries; any already there stay listed, as they still let senders through, so they can be removed. */}
      {showAllowed && (
        <EntryList
          id="spam-allowed"
          title="Allowed"
          description="Rules on their domain don't apply to them."
          label="Address or domain to allow"
          placeholder={SENDER}
          empty="Nobody is allowed by name"
          entries={settings.allowed}
          about={aboutSender}
          as={asSender}
          add={(entry) => update({ allow: [entry] })}
          remove={(entry) => update({ remove: [entry] })}
        />
      )}
      {/* Only where the server has a model for the filter (spamSettings): elsewhere nothing would read it. */}
      {settings.guidance !== undefined && <Guidance projectSlug={projectSlug} guidance={settings.guidance} max={maxGuidance} inOrder={inOrder} />}
      <TryMessage projectSlug={projectSlug} supportAddress={supportAddress} inOrder={inOrder} />
    </>
  );
}

/** The block rules: a field, a matcher and a value with Add (Sender domain and "is" to start), then each rule with Remove. */
function BlockRules({ projectSlug, rules, groups, maxValue, inOrder }: { projectSlug: string; rules: SpamRuleRow[]; groups: Record<string, string>; maxValue: number; inOrder: InOrder }) {
  const form = useRef<HTMLFormElement>(null);
  const [field, setField] = useState<SpamRuleField>("sender_domain");
  const [matcher, setMatcher] = useState<SpamRuleMatcher>("is");
  const [group, setGroup] = useState<string | null>(null);
  const byGroup = isGroupRule({ field });
  // A group's rule is "is" only.
  const matchers = byGroup ? [{ value: "is", label: SPAM_RULE_MATCHERS.is }] : SPAM_RULE_MATCHER_KEYS.map((key) => ({ value: key, label: SPAM_RULE_MATCHERS[key] }));
  // "User in group" only where there's a group to pick.
  const fields = SPAM_RULE_FIELD_KEYS.filter((key) => !isGroupRule({ field: key }) || Object.keys(groups).length > 0);
  const audiences = byGroup ? { everyone: SPAM_RULE_AUDIENCES.everyone } : SPAM_RULE_AUDIENCES;
  const groupItems = [{ value: null, label: "Pick a group" }, ...Object.entries(groups).map(([key, name]) => ({ value: key, label: name }))];
  const [appliesTo, setAppliesTo] = useState<SpamRuleAudience>("everyone");
  const update = useSpamUpdate(projectSlug, inOrder);
  const [state, action, pending] = useActionState<FormState, FormData>(async (_prev, formData) => {
    if (byGroup && !group) {
      return { error: "Pick a group" };
    }
    const rule = { field, matcher, appliesTo, value: byGroup ? group! : spamRuleValue(field, String(formData.get("value") ?? "")) };
    // Said here: the server takes one that's there already as done, and "Added" would be wrong.
    if (rules.some((other) => spamRuleKey(other) === spamRuleKey(rule))) {
      return { error: "That rule is already there" };
    }
    const result = await update({ addRules: [rule] });
    if (!result.error) {
      toast.success("Rule added");
      form.current?.reset();
      setGroup(null);
    }
    return result;
  }, {});
  useFocusAfterRemoval(rules.length, "spam-rule-value");
  /** A rule's value as it reads: a group's name for its key, or the key marked deleted. */
  const shownValue = (rule: SpamRuleRow) => (isGroupRule(rule) ? (Object.hasOwn(groups, rule.value) ? groups[rule.value] : `“${rule.value}” (deleted)`) : rule.value);
  return (
    <SettingsCard title="Block rules" count={rules.length}>
      <SettingBlock className="gap-2">
        {/* One line from a card 34rem wide; on a phone the value takes a line of its own. */}
        <form ref={form} {...keepingFields(action)} className="flex flex-wrap items-center gap-2">
          <Select
            items={SPAM_RULE_FIELDS}
            value={field}
            onValueChange={(next) => {
              setField(next as SpamRuleField);
              if (isGroupRule({ field: next as string })) {
                setMatcher("is");
                setAppliesTo("everyone");
              }
            }}
          >
            <SelectTrigger className="min-w-0 flex-1 basis-32 @min-[34rem]/settings:w-36 @min-[34rem]/settings:flex-none" aria-label="Field">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {fields.map((key) => (
                <SelectItem key={key} value={key}>
                  {SPAM_RULE_FIELDS[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select items={matchers} value={matcher} onValueChange={(next) => setMatcher(next as SpamRuleMatcher)}>
            <SelectTrigger className="min-w-0 flex-1 basis-32 @min-[34rem]/settings:w-32 @min-[34rem]/settings:flex-none" aria-label="Matcher">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {matchers.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {byGroup ? (
            <Select items={groupItems} value={group} onValueChange={(next) => setGroup(next as string | null)}>
              <SelectTrigger
                id="spam-rule-value"
                aria-label="Group"
                aria-invalid={state.error ? true : undefined}
                aria-describedby={state.error ? "spam-rule-error" : undefined}
                className="min-w-0 flex-1 basis-full @min-[34rem]/settings:basis-0"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {groupItems.map((item) => (
                  <SelectItem key={item.value ?? ""} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              id="spam-rule-value"
              name="value"
              required
              maxLength={maxValue}
              placeholder={matcher === "pattern" ? "*@*.spam.example" : PLACEHOLDERS[field]}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-label="Value"
              aria-invalid={state.error ? true : undefined}
              aria-describedby={state.error ? "spam-rule-error" : undefined}
              className="min-w-0 flex-1 basis-full @min-[34rem]/settings:basis-0"
            />
          )}
          <Select items={audiences} value={appliesTo} onValueChange={(next) => setAppliesTo(next as SpamRuleAudience)}>
            <SelectTrigger className="min-w-0 flex-1 basis-32 @min-[34rem]/settings:w-36 @min-[34rem]/settings:flex-none" aria-label="Applies to">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(audiences) as SpamRuleAudience[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {SPAM_RULE_AUDIENCES[key]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" variant="outline" disabled={pending} focusableWhenDisabled aria-label={pending ? undefined : "Add rule"}>
            {pending ? "Adding…" : "Add"}
          </Button>
        </form>
        {state.error && <FieldError id="spam-rule-error">{state.error}</FieldError>}
      </SettingBlock>
      {rules.length > 0 && (
        <ul aria-label="Block rules" className="flex flex-col divide-y">
          {rules.map((rule) => (
            <Entry
              key={rule.id}
              entry={describeSpamRule(rule, shownValue(rule))}
              shown={
                <>
                  {SPAM_RULE_FIELDS[rule.field]} · {SPAM_RULE_MATCHERS[rule.matcher]} · {shownValue(rule)}
                  {rule.fromReport && <span className="text-muted-foreground"> · from a report</span>}
                  {rule.appliesTo === "strangers" && <span className="text-muted-foreground"> · strangers only</span>}
                </>
              }
              removed="Rule removed"
              remove={() => update({ removeRules: [rule.id] })}
            />
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

/**
 * One removed: its row, and the ⋯ menu that had focus, is gone. Focus goes to the list's field. Only where it was lost:
 * one a teammate removed leaves focus where it is.
 */
function useFocusAfterRemoval(length: number, id: string) {
  const count = useRef(length);
  useEffect(() => {
    if (length < count.current && document.activeElement === document.body) {
      document.getElementById(id)?.focus();
    }
    count.current = length;
  }, [length, id]);
}

/**
 * A list as a card: its count beside the title, one field and Add (as Redirects' two fields, in the card), then its
 * entries, each with Remove under its ⋯. `about`: a muted word after an entry. `as`: an entry as the server compares
 * them, so one that's there already is said, not added.
 */
function EntryList({
  id,
  title,
  description,
  label,
  placeholder,
  empty,
  entries,
  about,
  as,
  add,
  remove,
}: {
  id: string;
  title: string;
  description: ReactNode;
  label: string;
  placeholder: string;
  empty: string;
  entries: string[];
  about?: (entry: string) => string | null;
  as: (entry: string) => string;
  add: (entry: string) => Promise<FormState>;
  remove: (entry: string) => Promise<FormState>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<FormState, FormData>(async (_prev, formData) => {
    const typed = String(formData.get("entry") ?? "");
    // Said here: the server takes one that's there already as done, and "Added" would be wrong.
    if (entries.some((entry) => as(entry) === as(typed))) {
      return { error: `${typed.trim()} is already on the list` };
    }
    const result = await add(typed);
    if (!result.error) {
      toast.success(`Added to ${title}`);
      form.current?.reset();
    }
    return result;
  }, {});
  useFocusAfterRemoval(entries.length, id);
  return (
    <SettingsCard title={title} count={entries.length} description={description}>
      <SettingBlock className="gap-2">
        <form ref={form} {...keepingFields(action)} className="flex items-center gap-2">
          <label htmlFor={id} className="sr-only">
            {label}
          </label>
          <Input
            id={id}
            name="entry"
            required
            maxLength={320}
            placeholder={placeholder}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? `${id}-error` : undefined}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="outline" disabled={pending} focusableWhenDisabled aria-label={pending ? undefined : `Add to ${title}`}>
            {pending ? "Adding…" : "Add"}
          </Button>
        </form>
        {state.error && <FieldError id={`${id}-error`}>{state.error}</FieldError>}
      </SettingBlock>
      {entries.length === 0 ? (
        <SettingBlock>
          <p className="text-sm text-muted-foreground">{empty}</p>
        </SettingBlock>
      ) : (
        <ul aria-label={title} className="flex flex-col divide-y">
          {entries.map((entry) => {
            const muted = about?.(entry);
            return (
              <Entry
                key={entry}
                entry={entry}
                shown={
                  <>
                    {entry}
                    {muted && <span className="text-muted-foreground"> {muted}</span>}
                  </>
                }
                removed={`${entry} removed`}
                remove={() => remove(entry)}
              />
            );
          })}
        </ul>
      )}
    </SettingsCard>
  );
}

/** An entry and its ⋯ menu: Remove, at once (adding it again undoes it). `entry`: its name to the ear. */
function Entry({ entry, shown, removed, remove }: { entry: string; shown: ReactNode; removed: string; remove: () => Promise<FormState> }) {
  const [pending, startTransition] = useTransition();
  return (
    <li className="flex items-center gap-2 px-4 py-2 @min-[34rem]/settings:px-5">
      <span className="min-w-0 flex-1 text-sm wrap-anywhere">{shown}</span>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={pending} focusableWhenDisabled aria-label={`Actions for ${entry}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-32">
          <DropdownMenuItem
            variant="destructive"
            onClick={() =>
              startTransition(async () => {
                const result = await remove();
                if (result.error) {
                  toast.error(result.error);
                } else {
                  toast.success(removed);
                }
              })
            }
          >
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/**
 * The AI spam check (checks 6 and 7): the team's guidance in its own words, saved with the page's "Save changes". Off
 * while it's empty: then the AI isn't asked.
 */
function Guidance({ projectSlug, guidance, max, inOrder }: { projectSlug: string; guidance: string; max: number; inOrder: InOrder }) {
  const update = useSpamUpdate(projectSlug, inOrder);
  const { state, pending, form } = useCustomizeForm({
    save: async (_prev, formData) => {
      const result = await update({ guidance: String(formData.get("guidance") ?? "") });
      if (!result.error) {
        toast.success("Guidance saved");
      }
      return result;
    },
  });
  return (
    <SettingsCard
      title={
        <>
          AI spam check <Badge variant={guidance.trim() ? "soft" : "secondary"}>{guidance.trim() ? "On" : "Off"}</Badge>
        </>
      }
      description="The AI checks what the rules miss."
    >
      {/* Locked while saving, as other settings forms: an edit made meanwhile would be lost. */}
      <form {...form} inert={pending} className="flex flex-col">
        <SettingBlock className="gap-2">
          <label htmlFor="spam-guidance" className="sr-only">
            Describe your spam
          </label>
          <Textarea
            id="spam-guidance"
            name="guidance"
            defaultValue={guidance}
            maxLength={max}
            rows={3}
            placeholder="Agencies offering SEO or design work are spam; questions about our API never are"
            aria-invalid={state.error ? true : undefined}
            aria-describedby={state.error ? "spam-guidance-error" : undefined}
          />
          {state.error && <FieldError id="spam-guidance-error">{state.error}</FieldError>}
        </SettingBlock>
      </form>
    </SettingsCard>
  );
}

/**
 * Try a message: one row whose "Try it" opens the form in a dialog (a rare tool, so it doesn't push the rules down).
 * What the filter would do with this email, and why. From takes "Name <address>" or an address; To starts as the
 * team's address (SpamSettings' `supportAddress`). Nothing is saved. Kept mounted while closed, so what was typed and said stays.
 */
function TryMessage({ projectSlug, supportAddress, inOrder }: { projectSlug: string; supportAddress: string; inOrder: InOrder }) {
  const trpc = useTRPCClient();
  const [state, action, pending] = useActionState<SpamTry, FormData>(async (_prev, formData) => {
    const to = String(formData.get("to") ?? "").trim();
    try {
      // Tried against the rules once the changes made before it are saved; out of the queue itself, as the AI may take a
      // while and a save made meanwhile needn't wait for it.
      await inOrder(async () => {});
      const { spam, why } = await trpc.spam.try.mutate({
        project: projectSlug,
        ...parseFrom(String(formData.get("from") ?? "")),
        to: to ? [to] : [],
        subject: String(formData.get("subject") ?? ""),
        text: String(formData.get("text") ?? ""),
      });
      return { spam, why };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }, {});
  return (
    <SettingsCard>
      <SettingRow label="Try a message" info="What the filter would do with a message, and why." inline>
        <Dialog>
          <DialogTrigger render={<Button variant="outline" />}>Try it</DialogTrigger>
          <DialogContent keepMounted className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Try a message</DialogTitle>
              <DialogDescription>Nothing is saved; the AI may read it.</DialogDescription>
            </DialogHeader>
            <form {...keepingFields(action)} className="@container/settings -mx-4 -mb-4 flex flex-col divide-y border-t">
              <SettingRow label="From" htmlFor="spam-try-from">
                <Input id="spam-try-from" name="from" required maxLength={540} placeholder="Kim Lee <kim@acme.example>" autoComplete="off" className="@min-[34rem]/settings:w-80" />
              </SettingRow>
              <SettingRow label="To" htmlFor="spam-try-to">
                <Input id="spam-try-to" name="to" type="email" defaultValue={supportAddress} maxLength={320} placeholder="support@acme.example" autoComplete="off" className="@min-[34rem]/settings:w-80" />
              </SettingRow>
              <SettingRow label="Subject" htmlFor="spam-try-subject">
                <Input id="spam-try-subject" name="subject" maxLength={200} autoComplete="off" className="@min-[34rem]/settings:w-80" />
              </SettingRow>
              <SettingBlock className="gap-2">
                <label htmlFor="spam-try-text" className="font-medium">
                  Message
                </label>
                <Textarea id="spam-try-text" name="text" rows={3} maxLength={10_000} />
              </SettingBlock>
              <SettingBlock className="gap-2 @min-[34rem]/settings:flex-row @min-[34rem]/settings:items-center">
                {/* The result and any error on the left; the dialog's one (primary) button at its right. */}
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <p role="status" className="text-sm wrap-anywhere">
                    {!pending && state.why && (state.spam ? `This would go to Spam: ${state.why}.` : `This would reach the Inbox: ${state.why}.`)}
                  </p>
                  {!pending && state.error && <FieldError>{state.error}</FieldError>}
                </div>
                <Button type="submit" disabled={pending} focusableWhenDisabled className="shrink-0 self-end @min-[34rem]/settings:self-center">
                  {pending ? "Trying…" : "Try it"}
                </Button>
              </SettingBlock>
            </form>
          </DialogContent>
        </Dialog>
      </SettingRow>
    </SettingsCard>
  );
}
