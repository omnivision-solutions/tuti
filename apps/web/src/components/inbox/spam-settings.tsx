"use client";

import { CheckIcon, MoreHorizontalIcon, PencilIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "cn";
import { type ReactNode, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { useCustomizeForm } from "@/components/customize-shell";
import { SettingBlock, SettingRow, SettingsCard } from "@/components/settings-card";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { keepingFields } from "@/lib/forms";
import { parseFrom } from "@/lib/email-from";
import { initial, timeAgo } from "@/lib/format";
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
import type { InputOf, OutputOf } from "@/server/operations/define";
import type { listSpamTestMessages, SpamRuleRow, SpamSettings as Settings, updateSpamSettings } from "@/server/operations/spam";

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

/** What Test a message says: the filter's verdict, or why it couldn't try. */
type SpamTry = { error?: string; spam?: boolean; why?: string };

const aboutSender = (entry: string) => (entry.includes("@") ? null : "and its subdomains");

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
 * Settings → Spam filter (docs/plan.md, Inbox automation, W2 and W2b; ST17): the spam filter's block rules,
 * its allowed list (shown only while it has entries, which can only be removed), the AI spam check's guidance, and Test a
 * message (a dialog). The rules and the list save as they're changed (see spam.update); the guidance with the page's
 * "Save changes".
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
  /** Test a message's To to start with: the team's own address once email forwarded from it has come, else the project's support address. */
  supportAddress: string;
}) {
  // Decided once per visit: removing the last entry leaves the card, with its empty line and the keyboard's focus in it.
  const [showAllowed] = useState(settings.allowed.length > 0);
  const inOrder = useInOrder();
  const update = useSpamUpdate(projectSlug, inOrder);
  return (
    <>
      <BlockRules projectSlug={projectSlug} rules={settings.rules} groups={groups} maxValue={maxValue} inOrder={inOrder} />
      {/* Takes no new entries; any already there stay listed, as they still let senders through, so they can be removed. */}
      {showAllowed && <AllowedList entries={settings.allowed} remove={(entry) => update({ remove: [entry] })} />}
      {/* Only where the server has a model for the filter (spamSettings): elsewhere nothing would read it. */}
      {settings.guidance !== undefined && <Guidance projectSlug={projectSlug} guidance={settings.guidance} max={maxGuidance} inOrder={inOrder} />}
      <TryMessage projectSlug={projectSlug} supportAddress={supportAddress} inOrder={inOrder} />
    </>
  );
}

/** Past this many rules the list gets Find and shows the newest `SHOWN` until "Show all". */
const FIND_FROM = 10;
const SHOWN = 8;

/**
 * The block rules: a field, a matcher and a value with Add (Sender domain and "is" to start), then each rule with Remove,
 * newest first. Past `FIND_FROM` rules, Find (on what a rule reads as) and the newest `SHOWN` with "Show all".
 */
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
  // Find's text and whether Show all was pressed (past FIND_FROM rules).
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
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
      // So the rule just added is listed, whatever Find held.
      setQuery("");
    }
    return result;
  }, {});
  useFocusAfterRemoval(rules.length, "spam-rule-value");
  /** A rule's value as it reads: a group's name for its key, or the key marked deleted. */
  const shownValue = (rule: SpamRuleRow) => (isGroupRule(rule) ? (Object.hasOwn(groups, rule.value) ? groups[rule.value] : `“${rule.value}” (deleted)`) : rule.value);
  const many = rules.length > FIND_FROM;
  const list = useRef<HTMLUListElement>(null);
  // Find and Show all go with the field: down to FIND_FROM rules they're cleared, so a later rule past it isn't hidden.
  if (!many && (query || all)) {
    setQuery("");
    setAll(false);
  }
  // Without the row's " · " (typed or pasted, or not), and its spaces as one.
  const plain = (text: string) => text.toLowerCase().replaceAll("·", " ").replace(/\s+/g, " ").trim();
  const words = many ? plain(query) : "";
  const readsAs = (rule: SpamRuleRow) =>
    plain(`${SPAM_RULE_FIELDS[rule.field]} ${SPAM_RULE_MATCHERS[rule.matcher]} ${shownValue(rule)}${rule.fromReport ? " from a report" : ""}${rule.appliesTo === "strangers" ? " strangers only" : ""}`);
  const found = words ? rules.filter((rule) => readsAs(rule).includes(words)) : rules;
  const listed = words || all || !many ? found : found.slice(0, SHOWN);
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
        {many && (
          <div className="mt-2 flex items-center gap-3">
            <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a rule" aria-label="Find a rule" autoComplete="off" className="min-w-0 flex-1" />
            <p role="status" className="shrink-0 text-sm text-muted-foreground">
              {words && `${found.length} of ${rules.length}`}
            </p>
          </div>
        )}
        {words && found.length === 0 && <p className="text-sm text-muted-foreground">No rules match “{query.trim()}”</p>}
      </SettingBlock>
      {listed.length > 0 && (
        <ul ref={list} aria-label="Block rules" className="flex flex-col divide-y">
          {listed.map((rule) => (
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
      {listed.length < found.length && (
        <SettingBlock className="py-2 @min-[34rem]/settings:py-2">
          <Button
            variant="link"
            className="h-auto self-start p-0"
            onClick={() => {
              // The button goes: focus on the first rule it brought, its ⋯.
              flushSync(() => setAll(true));
              list.current?.children[listed.length]?.querySelector("button")?.focus();
            }}
          >
            Show all {rules.length}
          </Button>
        </SettingBlock>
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
 * The allowed list as a card: its count beside the title, then its entries, each with Remove under its ⋯; none added
 * here. One removed, the focus goes to the list (or its empty line), its menu being gone.
 */
function AllowedList({ entries, remove }: { entries: string[]; remove: (entry: string) => Promise<FormState> }) {
  useFocusAfterRemoval(entries.length, "spam-allowed");
  return (
    <SettingsCard title="Allowed" count={entries.length} description="Rules on their domain don't apply to them.">
      {entries.length === 0 ? (
        <SettingBlock>
          <p id="spam-allowed" tabIndex={-1} className="text-sm text-muted-foreground outline-none">
            Nobody is allowed by name
          </p>
        </SettingBlock>
      ) : (
        <ul id="spam-allowed" tabIndex={-1} aria-label="Allowed" className="flex flex-col divide-y outline-none">
          {entries.map((entry) => {
            const muted = aboutSender(entry);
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
      description="Tuti AI checks what the rules miss."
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

/** An email Test a message offers (spam.messages). */
type TestMessage = OutputOf<typeof listSpamTestMessages>["messages"][number];

const FOLDERS = [
  { value: "inbox", label: "Inbox" },
  { value: "spam", label: "Spam" },
] as const;

/**
 * Test a message: one row whose "Test" opens a dialog (a rare tool, so it doesn't push the rules down). It lists the
 * newest emails in the Inbox or in Spam to pick one, or "Write your own"; then the form, the pick's or empty, to edit and
 * Test: what the filter would do with this email, and why. Nothing is saved. Kept mounted while closed, so what was
 * picked, typed and said stays.
 */
function TryMessage({ projectSlug, supportAddress, inOrder }: { projectSlug: string; supportAddress: string; inOrder: InOrder }) {
  const trpc = useTRPCClient();
  const [open, setOpen] = useState(false);
  // The list, or the form with what was picked ("own" for Write your own).
  const [picked, setPicked] = useState<{ message: TestMessage | null; folder: "inbox" | "spam" } | null>(null);
  const [folder, setFolder] = useState<"inbox" | "spam">("inbox");
  const [query, setQuery] = useState("");
  const [list, setList] = useState<{ messages?: TestMessage[]; error?: string }>({});
  const listing = open && !picked;
  // A new list (another folder, a search) starts at its top.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [list]);
  useEffect(() => {
    if (!listing) return;
    let current = true;
    // Typing waits a moment; the folder's first list doesn't.
    const timer = setTimeout(
      () =>
        trpc.spam.messages.query({ project: projectSlug, folder, q: query.trim() || undefined }).then(
          ({ messages }) => current && setList({ messages }),
          (error: unknown) => current && setList({ error: errorMessage(error) }),
        ),
      query ? 250 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [listing, folder, query, projectSlug, trpc]);
  return (
    <SettingsCard>
      <SettingRow label="Test a message" info="What the filter would do with a message, and why." inline>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger render={<Button variant="outline" />}>Test</DialogTrigger>
          <DialogContent
            keepMounted
            // The search, or From once a message is picked (autoFocus does it on each step's first showing).
            initialFocus={() => document.getElementById(picked ? "spam-try-from" : "spam-try-search")}
            className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto sm:max-w-xl"
          >
            <DialogHeader className="shrink-0">
              <DialogTitle>Test a message</DialogTitle>
              <DialogDescription>{picked ? "Nothing is saved; Tuti AI may read it." : "Pick a message to see where it would land."}</DialogDescription>
            </DialogHeader>
            {picked ? (
              <TryForm
                key={picked.message?.number ?? "own"}
                projectSlug={projectSlug}
                supportAddress={supportAddress}
                inOrder={inOrder}
                message={picked.message}
                from={picked.message ? FOLDERS.find((f) => f.value === picked.folder)!.label : null}
                change={() => setPicked(null)}
              />
            ) : (
              <div className="-mx-4 -mb-4 flex flex-col">
                {/* Searching and writing your own above the list, in view however long it is; on a phone Write your own is a full-width
                    button under them, never a stray one at the left. */}
                <div className="mx-4 mb-3 flex flex-wrap items-center gap-2">
                  <Segmented
                    name="spam-try-folder"
                    aria-label="Folder"
                    options={FOLDERS}
                    value={folder}
                    onValueChange={(next) => {
                      setList({});
                      setFolder(next);
                    }}
                  />
                  <Input id="spam-try-search" type="search" autoFocus aria-label="Search messages" placeholder="Search messages" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={200} className="min-w-0 flex-1 basis-40 sm:ml-auto sm:w-48 sm:flex-none" />
                  <Button variant="outline" className="w-full shrink-0 sm:w-auto" onClick={() => setPicked({ message: null, folder })}>
                    <PencilIcon aria-hidden />
                    Write your own
                  </Button>
                </div>
                {/* One height loading, listed or empty, so the dialog doesn't jump as a folder's emails come; at least 10rem in a short (zoomed) window, the dialog scrolling. */}
                <div ref={scroller} className="h-[max(10rem,min(24rem,calc(100dvh-16rem)))] overflow-y-auto border-t">
                  <ul aria-label="Messages" aria-busy={!list.messages && !list.error} className="flex flex-col">
                    {list.messages?.map((message) => {
                      // Its name only where DMARC proved the address: anyone can put any name in From.
                      const shown = (message.dmarc === "pass" && message.name) || message.sender;
                      return (
                        <li key={message.number} className="border-b last:border-b-0">
                          <button type="button" onClick={() => setPicked({ message, folder })} className="flex w-full min-w-0 items-start gap-3 px-4 py-2.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                            <Avatar aria-hidden className="mt-0.5 size-8 text-xs">
                              <AvatarFallback>{initial(shown)}</AvatarFallback>
                            </Avatar>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="flex min-w-0 items-baseline gap-2">
                                <span className="truncate font-medium">{shown}</span>
                                <span className="ml-auto shrink-0 text-xs text-muted-foreground">{timeAgo(new Date(message.createdAt))}</span>
                              </span>
                              <span className="truncate text-sm">{message.subject}</span>
                              {/* Its start: the row is a button, read out whole. */}
                              <span className="truncate text-sm text-muted-foreground">{message.text.slice(0, 160)}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                    {!list.messages &&
                      !list.error &&
                      [0, 1, 2, 3, 4].map((row) => (
                        <li key={row} aria-hidden className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0">
                          <Skeleton className="size-8 shrink-0 rounded-full" />
                          <span className="flex flex-1 flex-col gap-2 pt-0.5">
                            <Skeleton className="h-3.5 w-1/3" />
                            <Skeleton className="h-3.5 w-2/3" />
                            <Skeleton className="h-3.5 w-5/6" />
                          </span>
                        </li>
                      ))}
                  </ul>
                  <p role="status" className="px-4 py-10 text-center text-sm text-muted-foreground empty:hidden">
                    {list.error ?? (list.messages?.length === 0 ? (query.trim() ? `No messages match “${query.trim()}”` : `No emails in ${folder === "spam" ? "Spam" : "the Inbox"} yet`) : "")}
                  </p>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </SettingRow>
    </SettingsCard>
  );
}

/**
 * Test a message's form: a picked email's From, To, Subject and Message to edit (`from` names its folder, with Change
 * back to the list), or empty with To as the team's address (SpamSettings' `supportAddress`). From takes "Name
 * <address>" or an address; To one or more, comma-separated.
 */
function TryForm({
  projectSlug,
  supportAddress,
  inOrder,
  message,
  from,
  change,
}: {
  projectSlug: string;
  supportAddress: string;
  inOrder: InOrder;
  message: TestMessage | null;
  from: string | null;
  change: () => void;
}) {
  const trpc = useTRPCClient();
  // A name with quotes or angle brackets would read as part of the address in From: shown without them, and sent as it
  // came while From is left as shown.
  const name = message?.name.replace(/["<>]/g, "").trim();
  const shownFrom = message ? (name ? `${name} <${message.sender}>` : message.sender) : undefined;
  const [state, action, pending] = useActionState<SpamTry, FormData>(async (_prev, formData) => {
    const from = String(formData.get("from") ?? "");
    const parsed = parseFrom(from);
    // Still the picked email's sender (its name may have changed): tried with its DMARC result.
    const sameSender = message && parsed.sender.toLowerCase() === message.sender;
    const to = String(formData.get("to") ?? "")
      .split(",")
      .map((address) => address.trim())
      .filter(Boolean);
    try {
      // Tried against the rules once the changes made before it are saved; out of the queue itself, as the AI may take a
      // while and a save made meanwhile needn't wait for it.
      await inOrder(async () => {});
      const { spam, why } = await trpc.spam.try.mutate({
        project: projectSlug,
        ...(message && from === shownFrom ? { name: message.name, sender: message.sender } : parsed),
        to,
        // A picked email as it came: tried with its DMARC result while its address is From's; another sender's is passed.
        ...(sameSender && { dmarc: message.dmarc }),
        subject: String(formData.get("subject") ?? ""),
        text: String(formData.get("text") ?? ""),
      });
      return { spam, why };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }, {});
  return (
    // The email scrolls on its own above the bar with Test, which stays in view below it however short the window, and
    // however tall its result.
    <form {...keepingFields(action)} className="@container/settings -mx-4 -mb-4 flex min-h-0 flex-col divide-y border-t">
      {/* Never less than about two fields' height: below that (a tiny window, a long result) the dialog scrolls instead. */}
      <div className="flex min-h-32 flex-col divide-y overflow-y-auto">
        <SettingBlock className="flex-row items-center gap-2 bg-muted/50 py-2 text-sm text-muted-foreground">
          <span className="flex-1">{from ? `Picked from ${from}${message?.dmarc === "pass" ? "" : " · sender not verified"}` : "Your own message"}</span>
          <Button variant="link" size="sm" className="px-0" onClick={change}>
            Change
          </Button>
        </SettingBlock>
        {/* Labels above, From and To side by side: the whole email fits in a short dialog. */}
        <SettingBlock className="grid gap-3 @min-[34rem]/settings:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="spam-try-from" className="text-sm text-muted-foreground">
              From
            </label>
            <Input id="spam-try-from" name="from" autoFocus required maxLength={540} defaultValue={shownFrom} placeholder="Kim Lee <kim@acme.example>" autoComplete="off" />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="spam-try-to" className="text-sm text-muted-foreground">
              To
            </label>
            <Input id="spam-try-to" name="to" defaultValue={message ? message.to.join(", ") : supportAddress} maxLength={16_500} placeholder="support@acme.example" autoComplete="off" />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5 @min-[34rem]/settings:col-span-2">
            <label htmlFor="spam-try-subject" className="text-sm text-muted-foreground">
              Subject
            </label>
            <Input id="spam-try-subject" name="subject" defaultValue={message?.subject} maxLength={200} autoComplete="off" />
          </div>
        </SettingBlock>
        <SettingBlock className="gap-1.5">
          <label htmlFor="spam-try-text" className="text-sm text-muted-foreground">
            Message
          </label>
          {/* A long email scrolls inside the box, so Test stays in view. */}
          <Textarea id="spam-try-text" name="text" defaultValue={message?.text} rows={3} maxLength={10_000} className="max-h-[min(10rem,25dvh)]" />
        </SettingBlock>
      </div>
      <SettingBlock className="shrink-0 gap-2 py-3 @min-[34rem]/settings:flex-row @min-[34rem]/settings:items-center @min-[34rem]/settings:gap-3">
        {/* The decision and why, or an error; the dialog's one (primary) button at its right, under them on a phone. */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {/* The decision on one line, in green or red with its icon; why in small print under it. */}
          <p role="status" className="flex flex-col gap-0.5 wrap-anywhere">
            {!pending && state.why && (
              <>
                <span className={cn("flex items-center gap-1.5 text-sm font-semibold", state.spam ? "text-destructive" : "text-primary")}>
                  {state.spam ? <TriangleAlertIcon aria-hidden className="size-4 shrink-0" /> : <CheckIcon aria-hidden className="size-4 shrink-0" />}
                  {state.spam ? "Spam detected" : "Goes to Inbox"}
                </span>
                <span className="sr-only">. </span>
                <span className="text-xs text-muted-foreground">{state.why.charAt(0).toUpperCase() + state.why.slice(1)}.</span>
              </>
            )}
          </p>
          {!pending && state.error && <FieldError>{state.error}</FieldError>}
        </div>
        <Button type="submit" disabled={pending} focusableWhenDisabled className="shrink-0 self-end @min-[34rem]/settings:self-center">
          {pending ? "Testing…" : "Test"}
        </Button>
      </SettingBlock>
    </form>
  );
}
