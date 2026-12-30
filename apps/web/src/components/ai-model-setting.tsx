"use client";

import { cn } from "cn";
import { type ReactNode, useEffect, useId, useOptimistic, useRef, useState, useTransition } from "react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { SettingRow } from "@/components/settings-card";
import { Input } from "@/components/ui/input";
import { UpgradeDialog } from "@/components/upgrade-dialog";
import type { AiModelSettingProps } from "@/lib/ai-model-setting";
import { costLabel, costPerUse } from "@/lib/model-tiers";
import type { UpgradePrompt } from "@/lib/upgrade-prompt";
import { useInOrder, useTRPCClient } from "@/components/trpc";
import { TRPCClientError } from "@trpc/client";
import type { updateAiModels } from "@/server/operations/ai-models";
import type { InputOf } from "@/server/operations/define";

/**
 * An AI level (docs/plan.md, AI models by role): one level for a group of roles, saved as it's chosen; Custom lists a model
 * for each role. Without a group, the project's one level (ST22): a level puts every group on it, and Custom, saving
 * nothing, shows `children` (each group's own setting) as rows of the card. Its props come from `aiModels.setting` on the
 * server. A level the plan doesn't include looks like any other and opens the upgrade prompt, saving nothing.
 */
export function AiModelSetting({
  projectSlug,
  group,
  saved,
  used,
  levels,
  summary,
  notice,
  roles,
  listed,
  creditsPerDollar,
  label = "AI model",
  description,
  children,
}: AiModelSettingProps & {
  /** The row's name, where "AI model" wouldn't say which ("Code changes", among the groups). */
  label?: string;
  /** The row's line. */
  description?: string;
  /** The one level's Custom: each group's setting. */
  children?: ReactNode;
}) {
  const [, startTransition] = useTransition();
  const [optimistic, setShown] = useOptimistic(used);
  // The one level's Custom, open until a level is chosen: chosen without saving, or the groups differing as the page
  // loads. Never closed by a group's edit that makes them match, which would take away the row being used, focus with it.
  const [opened, setOpened] = useState(!group && used === "custom");
  const shown = opened ? "custom" : optimistic;
  // A level being saved: the segments take no second choice until it's over. A role's model being saved doesn't hold
  // them (leaving its box to click a level starts that save): saves run in order, so the level chosen after it wins.
  const [choosing, setChoosing] = useState(false);
  // The last prompt opened stays while the dialog closes.
  const [prompt, setPrompt] = useState<UpgradePrompt | null>(null);
  const [upgrading, setUpgrading] = useState(false);
  const trpc = useTRPCClient();
  // A model saved on leaving its box, then a level clicked: the level lands last, as chosen.
  const inOrder = useInOrder();
  const router = useRouter();
  const id = useId();
  // Checks switched off ("off" typed in its box): the box goes, taking keyboard focus with it; focus comes to the link to
  // its switch, as AutopilotChecksSwitch takes it there.
  const off = roles.some((role) => role.model === "off");
  const wasOff = useRef(off);
  const offLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!wasOff.current && off && document.activeElement === document.body) {
      offLink.current?.focus();
    }
    wasOff.current = off;
  }, [off]);

  /** Resolves with why it wasn't saved, if it wasn't. A level's reason goes in a toast; a role's model's under its box. */
  const save = (input: Omit<InputOf<typeof updateAiModels>, "project">, level?: typeof used) =>
    new Promise<string | undefined>((resolve) =>
      startTransition(async () => {
        if (level) {
          setShown(level);
        }
        // A save that fails (refused, the network, the server) is told, so the same choice can be sent again.
        const result = await inOrder(() => trpc.aiModels.update.mutate({ project: projectSlug, ...input })).then(
          () => ({ error: undefined }),
          (error: unknown) => ({ error: error instanceof TRPCClientError && error.shape ? error.message : "Couldn't save. Try again." }),
        );
        if (!result.error) {
          toast.success(group ? "AI model saved" : "AI level saved");
          // The summary and the roles' models in use come from the page.
          router.refresh();
        } else if (level) {
          toast.error(result.error);
        }
        if (level) {
          setChoosing(false);
        }
        resolve(result.error);
      }),
    );

  return (
    <>
      <div>
        <SettingRow
          label={<span id={`${id}-label`}>{label}</span>}
          description={description}
          // The models in use, a role a line, behind the ⓘ: beside the control they wrapped to three lines. The one level has none: its groups say.
          info={summary && summary.split(" · ").map((line) => <p key={line}>{line}</p>)}
        >
          {/* Read with the levels: the models in use, or the one level's line (which has none). */}
          <span id={`${id}-summary`} hidden>
            {summary || description}
          </span>
          {/* ponytail: each segment is a tab stop; arrow keys between them (roving focus) if anyone asks. */}
          <div role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={notice ? `${id}-summary ${id}-notice` : `${id}-summary`} className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-muted-foreground @min-[34rem]/settings:flex @min-[34rem]/settings:w-fit">
            {levels.map(({ level, name, upgrade }) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={shown === level}
                aria-describedby={upgrade ? `${id}-${level}` : undefined}
                // Not `disabled` while it saves: the segment just chosen would lose focus.
                aria-disabled={choosing || undefined}
                onClick={() => {
                  if (choosing) {
                    return;
                  }
                  if (upgrade) {
                    setPrompt(upgrade);
                    setUpgrading(true);
                  } else if (!group && level === "custom") {
                    setOpened(true);
                  } else if (level !== saved) {
                    // The one in use but not the one saved (Balanced, standing in for a level the plan lacks) can be chosen too.
                    setChoosing(true);
                    setOpened(false);
                    void save(group ? { levels: { [group]: level } } : { level: level as Exclude<typeof level, "custom"> }, level);
                  } else {
                    // Back to the one saved from Custom opened: nothing to save.
                    setOpened(false);
                  }
                }}
                className={cn(
                  "rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  shown === level && "bg-background text-foreground shadow-sm",
                )}
              >
                {name}
              </button>
            ))}
          </div>
          {levels.map(
            ({ level, upgrade }) =>
              upgrade && (
                <span key={level} id={`${id}-${level}`} hidden>
                  {upgrade.title}
                </span>
              ),
          )}
        </SettingRow>
        {(notice || (shown === "custom" && group)) && (
          <div className="-mt-1 flex flex-col gap-3 px-4 pb-4 text-sm @min-[34rem]/settings:px-5">
            {notice && (
              <p id={`${id}-notice`} className="text-muted-foreground">
                {notice}
              </p>
            )}
            {shown === "custom" && group && (
              <div className="flex flex-col gap-3 border-l pl-4">
                {roles.map((role) =>
                  // Switched off (Checks, by its switch on Code changes): said, with no model to pick until it's on again there.
                  role.model === "off" ? (
                    <p key={role.role} className="flex gap-4">
                      <span className="w-24 shrink-0 font-medium">{role.label}</span>
                      <span className="text-muted-foreground">
                        Off ·{" "}
                        <Link ref={offLink} href={`/app/${projectSlug}/settings/code-changes`} className="rounded-sm text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          Switch on in Code changes
                        </Link>
                      </span>
                    </p>
                  ) : (
                    <RoleModel key={role.role} {...role} listed={role.agent ? listed.filter((model) => model.tools) : listed} creditsPerDollar={creditsPerDollar} onPick={(model) => save({ [role.role]: model })} />
                  ),
                )}
              </div>
            )}
          </div>
        )}
        {prompt && <UpgradeDialog prompt={prompt} open={upgrading} onOpenChange={setUpgrading} />}
      </div>
      {/* The one level's Custom: each group's setting, a row of the card each. */}
      {shown === "custom" && !group && children}
    </>
  );
}

/** One role's model under Custom: an id from the endpoint's list, or typed; saved when one is picked from the list, a typed one on Enter or leaving the box. Empty is the server's own. */
function RoleModel({
  role,
  label,
  model,
  default: fallback,
  listed,
  creditsPerDollar,
  onPick,
}: AiModelSettingProps["roles"][number] & Pick<AiModelSettingProps, "listed" | "creditsPerDollar"> & { onPick: (model: string) => Promise<string | undefined> }) {
  const [value, setValue] = useState(model);
  // What was last sent, so picking from the list and then leaving the box saves once.
  const sent = useRef(model);
  const [error, setError] = useState<string>();
  const id = useId();
  const pick = async (next: string) => {
    if (next.trim() !== sent.current) {
      sent.current = next.trim();
      const refused = await onPick(next.trim());
      if (sent.current === next.trim()) {
        setError(refused);
        // One the server refused can be sent again.
        if (refused) {
          sent.current = model;
        }
      }
    }
  };
  const price = costLabel(costPerUse(role, listed.find((listing) => listing.id === (value.trim() || fallback))), creditsPerDollar);
  return (
    <div className="flex flex-col gap-1.5 @min-[34rem]/settings:flex-row @min-[34rem]/settings:items-center @min-[34rem]/settings:gap-4">
      <label htmlFor={id} className="w-24 shrink-0 font-medium">
        {label}
      </label>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Input
          id={id}
          list={`${id}-models`}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(undefined);
            // Chosen from the list (browsers mark it so, or don't mark it at all), not typed: an id typed may be the start of a longer one.
            const how = (event.nativeEvent as InputEvent).inputType;
            if ((how === undefined || how === "insertReplacementText") && listed.some((listing) => listing.id === event.target.value)) {
              void pick(event.target.value);
            }
          }}
          onBlur={() => void pick(value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              // Saved here, not by a form it may be in (Settings → Changelog's): the browser's own Enter submits that.
              event.preventDefault();
              void pick(value);
            }
          }}
          placeholder={fallback}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
        />
        <datalist id={`${id}-models`}>
          {listed.map((listing) => (
            <option key={listing.id} value={listing.id}>
              {listing.name}
            </option>
          ))}
        </datalist>
        {error && (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {price && <p className="text-xs text-muted-foreground">{price}</p>}
      </div>
    </div>
  );
}
