"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { usePreview } from "@/components/customize-shell";
import { SettingBlock, SettingRow, SettingsCard, SettingsPane } from "@/components/settings-card";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { listKeyDown, listPaste } from "@/lib/list-typing";
import { SPAM_RULE_FIELDS, SPAM_RULE_MATCHER_KEYS, SPAM_RULE_MATCHERS, type SpamRuleMatcher, spamRuleValue } from "@/lib/spam-rules";
import {
  ACTIONS,
  actionsFor,
  MATCH_FIELDS,
  type MatchField,
  matchValueProblem,
  MAX_MATCH_VALUE,
  MAX_WORKFLOW_CONDITIONS,
  MAX_WORKFLOW_NAME,
  MAX_WORKFLOW_REPLY,
  signedOutAllowed,
  TRIGGER_HINTS,
  TRIGGER_KEYS,
  TRIGGERS,
  type WorkflowAction,
  type WorkflowCondition,
  type WorkflowTrigger,
} from "@/lib/workflows";
import { useWorkflowSave } from "@/components/inbox/workflows";

/**
 * What the editor changes. `conditions`: all must match, none for everyone (a group's key "" while none is picked);
 * `reply`: Reply with set text's text; `translate`: sent in the user's language (a new set reply added here starts with it
 * on where the server has AI: with Translate conversations off it then waits for that to be turned on; one removed and
 * added back is as saved). Always sent as it is: the API takes one left out as off (an editor from before, still open).
 * `signedOut`: Include signed-out visitors, sent off where it isn't offered.
 */
type Draft = {
  name: string;
  trigger: WorkflowTrigger;
  conditions: WorkflowCondition[];
  actions: WorkflowAction["kind"][];
  reply: string;
  translate: boolean;
  enabled: boolean;
  signedOut: boolean;
};
const FIELDS = ["name", "trigger", "conditions", "actions", "reply", "translate", "enabled", "signedOut"] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const PROPERTIES = [{ value: "in_group", label: "User in group" }, ...MATCH_FIELDS.map((field) => ({ value: field, label: SPAM_RULE_FIELDS[field] }))];
const MATCHERS = SPAM_RULE_MATCHER_KEYS.map((key) => ({ value: key, label: SPAM_RULE_MATCHERS[key] }));
const IS = [{ value: "is", label: "is" }];
const PLACEHOLDERS: Record<MatchField, string> = {
  sender_domain: "acme.example",
  sender_address: "kim@acme.example",
  sender_name: "Kim",
  subject: "refund",
  body: "refund",
  subject_or_body: "refund",
  sent_to: "sales@acme.example",
};

/**
 * Settings → Workflows → a workflow (docs/plan.md, Inbox automation, W10), its whole page: the name in the title's place
 * (edited where it reads, no row of its own) and On beside "Save changes" in the header; then one form, When, If
 * (Everyone, or conditions that must all match), Then (numbered actions), and Delete in a card of its own. Saved by
 * "Save changes" (the form registers with the pane, so leaving with changes asks first). `id` null: a new one, for
 * `workflow.trigger`; saved, it goes to the list. `groups`: the project's reader groups, by key.
 */
/**
 * `translation`: whether set replies can be translated, as Settings → Languages' Translate conversations says: the server has
 * AI (`ai`), the project translates conversations (`on`), and credits apply (`credits`).
 */
export function WorkflowEditor({
  projectSlug,
  id,
  workflow,
  groups,
  translation,
}: {
  projectSlug: string;
  id: string | null;
  workflow: Draft;
  groups: Record<string, string>;
  translation: { ai: boolean; on: boolean; credits: boolean };
}) {
  const router = useRouter();
  const formId = useId();
  const [saved, setSaved] = useState(workflow);
  const [draft, setDraft] = useState(workflow);
  // The page brings what's stored now (a teammate's change, say, switched off from the list): it's what's saved, and
  // what the fields show where they weren't changed here.
  const [stored, setStored] = useState(workflow);
  if (!same(stored, workflow)) {
    setStored(workflow);
    setSaved(workflow);
    setDraft((current) => Object.fromEntries(FIELDS.map((field) => [field, same(current[field], saved[field]) ? workflow[field] : current[field]])) as Draft);
  }
  const [saving, startSaving] = useTransition();
  // The page's one queue, Delete's too: the pane is rendered here, so its queue (InOrderProvider) is under this one.
  const send = useWorkflowSave();
  // A new one goes to the list once added: nothing changes while it saves, as a change then wouldn't be saved. Its
  // controls stay focusable (read-only, or disabled but focusable), so the focus stays where it was.
  const locked = saving && id === null;
  const set = (change: Partial<Draft>) => {
    if (!locked) setDraft((current) => ({ ...current, ...change }));
  };
  // Tried to save: from then on what's missing says so.
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  const offered = actionsFor(draft.trigger);
  const actions = draft.actions.filter((kind) => offered.includes(kind));
  const { conditions } = draft;
  // Include signed-out visitors: only where a group condition reads it, the trigger offers actions that give them
  // nothing, and none of the others is picked.
  const signedOutOffered = conditions.some((condition) => condition.kind === "in_group") && offered.some((kind) => ACTIONS[kind].signedOut) && signedOutAllowed(actions);
  // What's wrong with each condition: a group deleted (through the release before, which didn't refuse it, or while this
  // page was open: the server refuses it too) always; the rest once a save was tried.
  const conditionProblems = conditions.map((condition) => {
    if (condition.kind === "in_group") {
      return !condition.group ? (Object.keys(groups).length > 0 ? "Pick a group" : "Add a group in Settings → User data first") : condition.group in groups ? null : "This group was deleted: pick another";
    }
    return matchValueProblem(condition.matcher, condition.field, spamRuleValue(condition.field, condition.value));
  });
  const conditionErrors = conditions.map((condition, at) => (tried || (condition.kind === "in_group" && condition.group && conditionProblems[at]) ? conditionProblems[at] : null));
  const nameError = tried && !draft.name.trim() ? "Give the workflow a name" : null;
  const actionsError = tried && actions.length === 0 ? "Add an action: a workflow needs one" : null;
  const replyMissing = actions.includes("reply_text") && !draft.reply.trim();
  const replyError = tried && replyMissing ? "Write the reply" : null;
  // Why the switch does nothing here, or what it costs: one line, as Settings → Languages says it.
  const translateNote = !translation.ai
    ? "Needs AI, which isn't set up on this server."
    : !translation.on
      ? "Needs Translate conversations, in Settings → Languages."
      : translation.credits && draft.translate
        ? "Uses credits."
        : null;
  const groupItems = [
    ...Object.entries(groups).map(([key, name]) => ({ value: key, label: name })),
    ...conditions.flatMap((condition) => (condition.kind === "in_group" && condition.group && !(condition.group in groups) ? [{ value: condition.group, label: `“${condition.group}” (deleted)` }] : [])),
  ];
  const triggerItems = TRIGGER_KEYS.map((trigger) => ({ value: trigger, label: TRIGGERS[trigger] }));
  const list = `/app/${projectSlug}/settings/workflows`;
  // Where the focus goes once a removed row (and its button) is gone: the next row's Remove, else the one before, else
  // Add action (an action's) or Everyone (the last condition's).
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (refocus.current) {
      document.querySelector<HTMLElement>(refocus.current)?.focus();
      refocus.current = null;
    }
  });
  const setCondition = (at: number, condition: WorkflowCondition) => set({ conditions: conditions.map((other, i) => (i === at ? condition : other)) });
  // Everyone picked keeps the conditions it cleared, for Conditions to bring back (an arrow key in the choice picks it).
  const [cleared, setCleared] = useState<WorkflowCondition[]>([]);
  // Add condition pressed with the list full: said under it till a row goes.
  const [atLimit, setAtLimit] = useState(false);
  if (atLimit && conditions.length < MAX_WORKFLOW_CONDITIONS) setAtLimit(false);
  const firstGroup = Object.keys(groups)[0];
  const newCondition = (): WorkflowCondition => (firstGroup ? { kind: "in_group", group: firstGroup } : { kind: "match", field: "subject", matcher: "contains", value: "" });

  const save = () => {
    setTried(true);
    setError(null);
    if (!draft.name.trim() || actions.length === 0 || conditionProblems.some(Boolean) || replyMissing) {
      return;
    }
    const clicked = draft;
    const sent = {
      ...draft,
      name: draft.name.trim(),
      conditions: conditions.map((condition) => (condition.kind === "match" ? { ...condition, value: condition.value.trim() } : condition)),
      actions,
      reply: draft.reply.trim(),
      signedOut: signedOutOffered && draft.signedOut,
    };
    startSaving(async () => {
      // Only what changed here (all of it for a new one): what's left out stays as stored, a teammate's change too.
      const changed = (field: (typeof FIELDS)[number]) => id === null || !same(sent[field], saved[field]);
      const workflowActions = sent.actions.map((kind) => (kind === "reply_text" ? { kind, text: sent.reply, translate: sent.translate } : { kind }));
      const result = await send((client) =>
        id === null
          ? client.workflows.create.mutate({
              project: projectSlug,
              name: sent.name,
              trigger: sent.trigger,
              conditions: sent.conditions,
              actions: workflowActions,
              enabled: sent.enabled,
              signedOut: sent.signedOut,
            })
          : client.workflows.update.mutate({
              project: projectSlug,
              id,
              ...(changed("name") && { name: sent.name }),
              ...(changed("trigger") && { trigger: sent.trigger }),
              ...(changed("conditions") && { conditions: sent.conditions }),
              ...((changed("actions") || changed("reply") || changed("translate")) && { actions: workflowActions }),
              ...(changed("enabled") && { enabled: sent.enabled }),
              ...(changed("signedOut") && { signedOut: sent.signedOut }),
            }),
      );
      if (result.error) {
        setError(result.error);
        // What may have changed meanwhile (a group deleted) comes in, so the editor says so itself.
        router.refresh();
        return;
      }
      setSaved(sent);
      // What's saved, unless it was changed while it saved: that's still a change to save.
      setDraft((current) => (current === clicked ? sent : current));
      setTried(false);
      if (id === null) {
        toast.success(`Added ${sent.name}`);
        router.push(list);
      } else {
        toast.success(`Saved ${sent.name}`);
        router.refresh();
      }
    });
  };

  return (
    <SettingsPane
      title={id === null ? "New workflow" : saved.name}
      back={{ href: list, label: "Workflows" }}
      field={
        <input
          id="workflow-name"
          aria-label="Name"
          placeholder="Name this workflow"
          autoComplete="off"
          value={draft.name}
          readOnly={locked}
          maxLength={MAX_WORKFLOW_NAME}
          onChange={(event) => set({ name: event.currentTarget.value })}
          // Enter saves, as in the form's fields; Escape puts back what's saved.
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (dirty && !saving) (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
            } else if (event.key === "Escape" && draft.name !== saved.name) {
              event.preventDefault();
              set({ name: saved.name });
            }
          }}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? "workflow-name-error" : undefined}
          // Reads as the title (its font and size, shrinking with the header) till hovered or focused. Its fill reaches
          // left of the text only at full size: once the header has shrunk (--p 1), the way back's arrow is there.
          className="-mr-2 ml-[calc(-0.5rem*(1-var(--p)))] block w-[calc(100%+0.5rem+0.5rem*(1-var(--p)))] min-w-0 truncate rounded-lg border border-transparent bg-transparent px-2 [font:inherit] [letter-spacing:inherit] transition-colors outline-none placeholder:text-muted-foreground/75 hover:bg-muted focus-visible:border-ring focus-visible:bg-card focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:focus-visible:bg-background"
        />
      }
      below={nameError && <FieldError id="workflow-name-error" className="mt-1.5">{nameError}</FieldError>}
      actions={
        // Its word hidden on phones, where the room goes to the name.
        <Label className="mr-2.5 gap-2 @min-[48rem]/app:mr-3.5">
          <span className="@max-[48rem]/app:sr-only">On</span>
          <Switch id="workflow-on" aria-readonly={locked || undefined} checked={draft.enabled} onChange={(event) => set({ enabled: event.currentTarget.checked })} />
        </Label>
      }
    >
      <Registered formId={formId} dirty={dirty} saving={saving} />
      <form
        id={formId}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        // Enter in a text field saves, as "Save changes" would (the selects' own fields keep the browser from doing it).
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement && event.target.type === "text") {
            event.preventDefault();
            if (dirty && !saving) event.currentTarget.requestSubmit();
          }
        }}
        className="flex flex-col gap-7"
      >
        <SettingsCard title={<span id="workflow-when-label">When</span>} info={TRIGGER_HINTS[draft.trigger]}>
          <SettingBlock>
            <Select items={triggerItems} value={draft.trigger} readOnly={locked} onValueChange={(next) => set({ trigger: next as WorkflowTrigger })}>
              <SelectTrigger className="w-full" aria-labelledby="workflow-when-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {triggerItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingBlock>
        </SettingsCard>

        <SettingsCard title={<span id="workflow-if-label">If</span>} info="All must match, checked each time it runs.">
          <SettingBlock>
            <Segmented
              name="workflow-who"
              aria-labelledby="workflow-if-label"
              options={[
                { value: "everyone", label: "Everyone" },
                { value: "conditions", label: "Conditions" },
              ]}
              value={conditions.length > 0 ? "conditions" : "everyone"}
              onValueChange={(next) => {
                if (locked) return;
                setCleared(next === "everyone" ? conditions : []);
                set({ conditions: next === "everyone" ? [] : cleared.length > 0 ? cleared : [newCondition()] });
              }}
            />
            {conditions.length > 0 && (
              <>
                <ul aria-label="Conditions" className="flex flex-col gap-3">
                  {conditions.map((condition, at) => (
                    <ConditionRow
                      key={at}
                      at={at}
                      condition={condition}
                      error={conditionErrors[at] ?? null}
                      groupItems={groupItems}
                      locked={locked}
                      onChange={(next) => setCondition(at, next)}
                      onRemove={() => {
                        const next = at + 1 < conditions.length ? at : at - 1;
                        refocus.current = next >= 0 ? `#workflow-remove-condition-${next}` : 'input[name="workflow-who"][value="everyone"]';
                        set({ conditions: conditions.filter((_, i) => i !== at) });
                      }}
                    />
                  ))}
                </ul>
                <Button
                  id="workflow-add-condition"
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-fit border-dashed"
                  disabled={locked}
                  focusableWhenDisabled
                  aria-describedby={atLimit ? "workflow-conditions-limit" : undefined}
                  onClick={() => (conditions.length >= MAX_WORKFLOW_CONDITIONS ? setAtLimit(true) : set({ conditions: [...conditions, newCondition()] }))}
                >
                  <PlusIcon aria-hidden /> Add condition
                </Button>
                {atLimit && <FieldError id="workflow-conditions-limit">Up to {MAX_WORKFLOW_CONDITIONS} conditions</FieldError>}
                {signedOutOffered && (
                  <div className="flex flex-col gap-1.5">
                    <Label className="w-fit cursor-pointer font-normal">
                      <Switch
                        id="workflow-signed-out"
                        aria-readonly={locked || undefined}
                        aria-describedby="workflow-signed-out-note"
                        checked={draft.signedOut}
                        onChange={(event) => set({ signedOut: event.currentTarget.checked })}
                      />
                      Include signed-out visitors
                    </Label>
                    <p id="workflow-signed-out-note" className="text-sm text-muted-foreground">
                      By the email they type, so anyone can check who&apos;s in the group.
                    </p>
                  </div>
                )}
              </>
            )}
          </SettingBlock>
        </SettingsCard>

        <SettingsCard title="Then" count={actions.length}>
          {actions.length > 0 && (
            <ol aria-label="Actions" className="flex flex-col divide-y">
              {actions.map((kind, at) => (
                <li key={kind} className="flex flex-col gap-3 px-4 py-3.5 @min-[34rem]/settings:px-5">
                  <div className="flex items-start gap-3">
                    <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground tabular-nums">
                      {at + 1}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium">{ACTIONS[kind].label}</span>
                      <span className="text-sm text-muted-foreground">{ACTIONS[kind].hint}</span>
                    </div>
                    <Button
                      id={`workflow-remove-${kind}`}
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={locked}
                      focusableWhenDisabled
                      aria-label={`Remove ${ACTIONS[kind].label}`}
                      onClick={() => {
                        const next = actions[at + 1] ?? actions[at - 1];
                        refocus.current = next ? `#workflow-remove-${next}` : "#workflow-add-action";
                        // A set reply removed takes the switch adding one turned on with it.
                        set({ actions: actions.filter((other) => other !== kind), ...(kind === "reply_text" && { translate: saved.translate }) });
                      }}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  {kind === "reply_text" && (
                    <div className="flex flex-col gap-1.5 @min-[34rem]/settings:pl-8">
                      <Textarea
                        aria-label="Reply"
                        rows={3}
                        value={draft.reply}
                        readOnly={locked}
                        maxLength={MAX_WORKFLOW_REPLY}
                        onChange={(event) => set({ reply: event.currentTarget.value })}
                        onKeyDown={listKeyDown}
                        onPaste={listPaste}
                        aria-invalid={replyError ? true : undefined}
                        aria-describedby={replyError ? "workflow-reply-error" : undefined}
                      />
                      {replyError && <FieldError id="workflow-reply-error">{replyError}</FieldError>}
                      <Label className="mt-1.5 w-fit cursor-pointer font-normal">
                        <Switch
                          id="workflow-reply-translate"
                          aria-readonly={locked || undefined}
                          aria-describedby={translateNote ? "workflow-reply-translate-note" : undefined}
                          checked={draft.translate}
                          // Without AI it can't be turned on, only off (one saved through the API). Not disabled, which would drop
                          // keyboard focus as it's turned off: turning it on is ignored instead.
                          aria-disabled={(!translation.ai && !draft.translate) || undefined}
                          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                          onChange={(event) => {
                            if (translation.ai || !event.currentTarget.checked) {
                              set({ translate: event.currentTarget.checked });
                            }
                          }}
                        />
                        Translate into the user&apos;s language
                      </Label>
                      {translateNote && (
                        <p id="workflow-reply-translate-note" className="text-sm text-muted-foreground">
                          {translateNote}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          <SettingBlock>
            <DropdownMenu>
              <DropdownMenuTrigger id="workflow-add-action" render={<Button type="button" variant="outline" className="w-full border-dashed" disabled={locked} focusableWhenDisabled />}>
                <PlusIcon aria-hidden /> Add action
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" className="w-auto min-w-40">
                {offered.map((kind) => (
                  <DropdownMenuItem key={kind} disabled={actions.includes(kind)} onClick={() => set({ actions: [...actions, kind], ...(kind === "reply_text" && { translate: saved.actions.includes("reply_text") ? saved.translate : translation.ai }) })}>
                    {ACTIONS[kind].label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </SettingBlock>
        </SettingsCard>
        {actionsError && <FieldError className="-mt-5">{actionsError}</FieldError>}

        {error && <FieldError className="-mt-5">{error}</FieldError>}

        {id !== null && <DeleteWorkflow projectSlug={projectSlug} id={id} name={saved.name} save={send} onDeleted={() => router.push(list)} />}
      </form>
    </SettingsPane>
  );
}

/** The form's place in the pane's "Save changes" (inside the pane, whose provider it reads). */
function Registered({ formId, dirty, saving }: { formId: string; dirty: boolean; saving: boolean }) {
  const { register } = usePreview();
  useEffect(() => register(formId, { dirty, pending: saving, saving }), [register, formId, dirty, saving]);
  useEffect(() => () => register(formId, null), [register, formId]);
  return null;
}

/**
 * One of If's conditions: what it reads (User in group, or one of the spam rules' fields), how, and the group or the
 * text. One line from 34rem of the card; on a phone the value goes under the two selects.
 */
function ConditionRow({
  at,
  condition,
  error,
  groupItems,
  locked,
  onChange,
  onRemove,
}: {
  at: number;
  condition: WorkflowCondition;
  error: string | null;
  groupItems: { value: string; label: string }[];
  locked: boolean;
  onChange: (condition: WorkflowCondition) => void;
  onRemove: () => void;
}) {
  const n = at + 1;
  const errorId = `workflow-condition-${at}-error`;
  const invalid = error ? { "aria-invalid": true as const, "aria-describedby": errorId } : {};
  const property = condition.kind === "in_group" ? "in_group" : condition.field;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)_auto] gap-2 @min-[34rem]/settings:grid-cols-[minmax(0,11rem)_minmax(0,9rem)_minmax(0,1fr)_auto]">
        <Select
          items={PROPERTIES}
          value={property}
          readOnly={locked}
          onValueChange={(next) =>
            onChange(
              next === "in_group"
                ? { kind: "in_group", group: "" }
                : { kind: "match", field: next as MatchField, matcher: condition.kind === "match" ? condition.matcher : "contains", value: condition.kind === "match" ? condition.value : "" },
            )
          }
        >
          <SelectTrigger className="w-full" aria-label={`Condition ${n} property`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROPERTIES.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={condition.kind === "in_group" ? IS : MATCHERS}
          value={condition.kind === "in_group" ? "is" : condition.matcher}
          readOnly={locked}
          onValueChange={(next) => condition.kind === "match" && onChange({ ...condition, matcher: next as SpamRuleMatcher })}
        >
          <SelectTrigger className="w-full" aria-label={`Condition ${n} matcher`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(condition.kind === "in_group" ? IS : MATCHERS).map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="col-span-2 row-start-2 @min-[34rem]/settings:col-span-1 @min-[34rem]/settings:col-start-3 @min-[34rem]/settings:row-start-1">
          {condition.kind === "in_group" ? (
            <Select items={groupItems} value={condition.group || null} readOnly={locked} onValueChange={(next) => onChange({ kind: "in_group", group: (next as string | null) ?? "" })}>
              <SelectTrigger className="w-full" aria-label={`Condition ${n} group`} {...invalid}>
                <SelectValue placeholder="Pick a group" />
              </SelectTrigger>
              <SelectContent>
                {groupItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input
              aria-label={`Condition ${n} value`}
              value={condition.value}
              readOnly={locked}
              maxLength={MAX_MATCH_VALUE}
              placeholder={condition.matcher === "pattern" ? "*refund*" : PLACEHOLDERS[condition.field]}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => onChange({ ...condition, value: event.currentTarget.value })}
              {...invalid}
            />
          )}
        </div>
        <Button
          id={`workflow-remove-condition-${at}`}
          type="button"
          variant="ghost"
          size="icon"
          className="col-start-3 row-start-1 @min-[34rem]/settings:col-start-4"
          disabled={locked}
          focusableWhenDisabled
          aria-label={`Remove condition ${n}`}
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      </div>
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </li>
  );
}

/** Delete, in a card of its own at the end: it asks first. */
function DeleteWorkflow({ projectSlug, id, name, save, onDeleted }: { projectSlug: string; id: string; name: string; save: ReturnType<typeof useWorkflowSave>; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, startDeleting] = useTransition();
  const router = useRouter();
  return (
    <SettingsCard>
      <SettingRow label="Delete workflow" description="It stops running for new messages." inline>
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <Button type="button" variant="outline" size="sm" className="text-destructive" onClick={() => setConfirming(true)}>
            Delete
          </Button>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="wrap-anywhere">Delete {name}?</AlertDialogTitle>
              <AlertDialogDescription>It stops running for new messages. The notes it left in conversations stay.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                focusableWhenDisabled
                onClick={() =>
                  startDeleting(async () => {
                    const result = await save((client) => client.workflows.delete.mutate({ project: projectSlug, id }));
                    if (result.error) {
                      toast.error(result.error);
                      // What may have changed meanwhile (this one deleted elsewhere: the page then goes to the list) comes in.
                      router.refresh();
                    } else {
                      setConfirming(false);
                      toast.success(`Deleted ${name}`);
                      onDeleted();
                    }
                  })
                }
              >
                Delete
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SettingRow>
    </SettingsCard>
  );
}
