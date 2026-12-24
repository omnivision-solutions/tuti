"use client";

import { ClockIcon, ExternalLinkIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { Suspense, use, useActionState, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { cn } from "cn";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { type DnsStatus, DnsRecordList } from "@/components/dns-setup";
import { OneClickDnsButton } from "@/components/one-click-dns";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { UpgradeDialog } from "@/components/upgrade-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingRow, SettingsCard } from "@/components/settings-card";
import { timeAgo } from "@/lib/format";
import { splitSenderAddress } from "./sender-address";
import { keepingFields } from "@/lib/forms";
import { EMAIL_FORWARDING_DOCS, type MailProvider } from "@/lib/mail-providers";
import type { OneClickDns } from "@/server/domain-connect";
import type { UpgradePrompt } from "@/lib/upgrade-prompt";
import { formatDeadline } from "@tuti/shared/dates";

/** One of the project's own domains, as support.get gives it (`email.ownDomain.domains`). */
export type Domain = {
  domain: string;
  address: string | null;
  records: { type: "CNAME"; name: string; value: string }[];
  verified: boolean;
  /** Whether mail goes from it now: verified, and not taking a new key (support.get). */
  sending: boolean;
  checkedAt: Date | string | null;
  error: string | null;
  /** Its return path record isn't found: it sends on DKIM alone. */
  returnPathMissing: boolean;
  /** Its record missed: the last day to fix it before it's removed. */
  fixBy?: Date | string | null;
  receivedAt: Date | string | null;
};

type SenderKind = "default" | "conversations" | "changelog" | "feedback" | "signIn";

type OwnDomain = {
  /** On the project's plan: once downgraded, a verified domain waits, and replies come from the support address. */
  included: boolean;
  /** Every domain the project has, its first first: replies come from the first's address unless a sender says otherwise. */
  domains: Domain[];
  senders: { kind: SenderKind; name: string | null; address: string }[];
  /** Who each kind comes from without its own sender, as ownSender sends it (null: the Tuti address; the changelog isn't sent). */
  defaults: Record<SenderKind, { name: string | null; address: string } | null>;
};

/** On one of the project's domains that sends now (verified, no new key under way), on its plan: a sender there is used (ownSender). */
const sendsFrom = (own: Omit<OwnDomain, "defaults">, address: string, domains = own.domains) => own.included && domains.some((domain) => domain.sending && address.endsWith(`@${domain.domain}`));

/**
 * On one of the project's verified domains, on its plan: a sender there stays the kind's (a new key under way pauses it
 * for its hour, then it's used again, and the changelog waits for it), so it's never offered as one to clear.
 */
const keptFor = (own: Omit<OwnDomain, "defaults">, address: string) => own.included && own.domains.some((domain) => domain.verified && address.endsWith(`@${domain.domain}`));

/**
 * Where replies come from once a domain is removed, as ownSender works it out without it: the replies' sender or the
 * default one on a domain that still sends, else the first domain (the next taking the first's place), else the support
 * address.
 */
export function removedNote(own: Omit<OwnDomain, "defaults">, domain: string, supportAddress: string) {
  const rest = own.domains.filter((other) => other.domain !== domain);
  const sender = (["conversations", "default"] as const).map((kind) => own.senders.find((set) => set.kind === kind)).find((set) => set && sendsFrom(own, set.address, rest));
  if (sender) {
    return `Replies come from ${sender.address}.`;
  }
  const first = rest[0];
  if (first?.address && own.included && (first.verified || own.domains[0]?.domain === domain)) {
    if (first.sending) {
      return `Replies come from ${first.address}.`;
    }
    return `${first.address} takes its place: replies come from ${supportAddress} until ${first.verified ? "its new key is in" : "it's verified"}.`;
  }
  return `Replies come from ${supportAddress}.`;
}

/** Sends with nothing left to fix: its row shows no records. */
const done = (domain: Domain) => domain.verified && !domain.error && !domain.returnPathMissing;

/** Where a domain stands, in a word or two, on its row and atop its records. */
export function domainStatus(domain: Domain, included: boolean): { label: string; variant: "soft" | "outline" | "destructive" | "highlight" } {
  // The plan first: without it, records in DNS don't change where emails come from.
  if (!included) {
    return { label: "Not on your plan", variant: "outline" };
  }
  // An error that says its record is right (the provider checking it again, the server's own records): nothing for its
  // team to fix, so not told to.
  if (domain.error && RECORD_RIGHT.test(domain.error)) {
    return { label: "Checking", variant: "highlight" };
  }
  if (domain.error) {
    // Verified with an error: it still sends while its team fixes it (a flattened record), or it's let go.
    return { label: domain.verified ? "Fix DNS" : "Not verified", variant: "destructive" };
  }
  if (!domain.verified) {
    return { label: "Waiting for DNS", variant: "highlight" };
  }
  return domain.returnPathMissing ? { label: "Return path missing", variant: "outline" } : { label: "Verified", variant: "soft" };
}

/**
 * The errors whose record is right (the provider checking it again or its check not passing, the server's own records
 * not set up): packages/jobs email-domains.ts's texts.
 */
// ponytail: matched on the jobs' error texts; a code beside the error when a third such text comes.
const RECORD_RIGHT = /^Its record is right|nothing to change on your side/;

/**
 * Each record's own state (docs/plan.md, EP10). On the server's two records: the DKIM record verified with the
 * domain, failed while an error says it's wrong (lost, flattened, pointing elsewhere), and the return path as Tuti's
 * last lookup found it. A domain on its provider's own records: each as the domain is.
 */
export function recordStatuses(domain: Domain): DnsStatus[] {
  const dkim: DnsStatus = domain.error ? (RECORD_RIGHT.test(domain.error) ? "verified" : "failed") : domain.verified ? "verified" : "pending";
  if (!serverRecords(domain)) {
    return domain.records.map(() => dkim);
  }
  const returnPath: DnsStatus = !domain.checkedAt || (domain.returnPathMissing && !domain.verified) ? "pending" : domain.returnPathMissing ? "missing" : "verified";
  return [dkim, returnPath];
}

/** On the server's own two records (its DKIM record and its return path), not its provider's. */
const serverRecords = (domain: Domain) => domain.records.length === 2 && domain.records[1]!.name === `rp.${domain.domain}`;

/** The line under a domain's row: when it's removed unless fixed, else what's wrong (on the plan or not). Nothing for one that's fine. */
function domainLine(domain: Domain) {
  const deadline = domain.fixBy ? formatDeadline(new Date(domain.fixBy)) : null;
  if (deadline) {
    return domain.error || domain.verified ? `Fix it before ${deadline}, or it's removed.` : `Add its records before ${deadline}, or it's removed.`;
  }
  return domain.error ? `${domain.error}.` : null;
}

/** Atop a domain's records: off the plan, that first; then what's wrong, else what to do. */
export function recordsNote(domain: Domain, included: boolean) {
  const wrong = [!included && "Your plan doesn't include sending from your own domain.", domain.error && `${domain.error}.`].filter(Boolean).join(" ");
  return wrong || `Add ${domain.records.length === 1 ? "this record" : `these ${domain.records.length} records`} at your domain's DNS provider, then check.`;
}

/**
 * Settings → Inbox › Email: the team's own domains (a row each, its state on the right, and its records in a dialog
 * while it waits or needs fixing), then who each kind of email comes from (support.setEmailSender).
 */
export function EmailDomainSettings({
  projectSlug,
  projectName,
  own,
  supportAddress,
  oneClick,
  upgrade,
}: {
  projectSlug: string;
  projectName: string;
  own: OwnDomain;
  supportAddress: string;
  /** By domain: where its DNS provider can add its records itself, while they're needed. */
  oneClick?: Record<string, Promise<OneClickDns | null>>;
  /** Where the project's plan doesn't include it: what "Add domain" says instead (docs/design.md, Interaction). */
  upgrade?: UpgradePrompt | null;
}) {
  return (
    <>
      <SettingsCard id="domains">
        <SettingRow label={<CardHeading>Domains</CardHeading>} inline>
          <AddDomain projectSlug={projectSlug} first={own.domains.length === 0} upgrade={upgrade} />
        </SettingRow>
        {own.domains.map((domain, i) => (
          <DomainRow
            key={domain.domain}
            projectSlug={projectSlug}
            domain={domain}
            first={i === 0}
            included={own.included}
            oneClick={oneClick?.[domain.domain]}
            note={removedNote(own, domain.domain, supportAddress)}
          />
        ))}
      </SettingsCard>
      {/* Senders only go from a verified domain: with none, every email comes from the support address. */}
      {own.included && own.domains.some((domain) => domain.verified) && (
        <Senders projectSlug={projectSlug} projectName={projectName} own={own} />
      )}
    </>
  );
}

/** A card's title inside it, on its first row (the Domains and Senders cards). */
const CardHeading = ({ children }: { children: string }) => <h2 className="text-[0.9375rem] font-semibold">{children}</h2>;

function AddDomain({ projectSlug, first, upgrade }: { projectSlug: string; first: boolean; upgrade?: UpgradePrompt | null }) {
  const [open, setOpen] = useState(false);
  // Each opening a fresh form: no address or error left from the last.
  const [opened, setOpened] = useState(0);
  return (
    <>
      {upgrade && (
        <span id="email-domain-plan" hidden>
          {upgrade.title}
        </span>
      )}
      <Button
        id={ADD_DOMAIN}
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        {...(upgrade && { "aria-describedby": "email-domain-plan" })}
        onClick={() => {
          setOpened(opened + 1);
          setOpen(true);
        }}
      >
        <PlusIcon aria-hidden /> Add domain
      </Button>
      {upgrade ? (
        <UpgradeDialog prompt={upgrade} open={open} onOpenChange={setOpen} />
      ) : (
        <AddDomainDialog key={opened} projectSlug={projectSlug} first={first} open={open} onOpenChange={setOpen} />
      )}
    </>
  );
}

const ADD_DOMAIN = "add-email-domain";

function AddDomainDialog({ projectSlug, first, open, onOpenChange }: { projectSlug: string; first: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [state, action, pending] = useActionState<{ error?: string }, FormData>(async (_prev, formData) => {
    try {
      // A new domain only: one the project has (another admin's since the page was read) is refused; and the first
      // alone, never one beside a first another admin added meanwhile.
      await trpc.support.setEmailDomain.mutate({ project: projectSlug, domain: String(formData.get("domain") ?? "").trim(), adding: true, ...(first && { first: true }) });
    } catch (error) {
      return { error: errorMessage(error) };
    }
    // Closed with the refresh that lists it.
    onOpenChange(false);
    router.refresh();
    return {};
  }, {});
  return (
    <Dialog open={open} onOpenChange={(next) => (next || !pending) && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <form {...keepingFields(action)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Add domain</DialogTitle>
          </DialogHeader>
          <Field data-invalid={state.error ? true : undefined}>
            <FieldLabel htmlFor="email-domain-name">Domain</FieldLabel>
            <Input
              id="email-domain-name"
              name="domain"
              autoFocus
              required
              maxLength={253}
              placeholder="yourcompany.com"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="url"
              aria-invalid={state.error ? true : undefined}
            />
            {state.error && <FieldError>{state.error}</FieldError>}
          </Field>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" disabled={pending} />}>Cancel</DialogClose>
            <Button type="submit" disabled={pending} focusableWhenDisabled>
              {pending ? "Adding…" : "Add domain"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A domain: its name, its state, "View DNS records" while it has something to fix, and its ⋯ menu. */
function DomainRow({
  projectSlug,
  domain,
  first,
  included,
  oneClick,
  note,
}: {
  projectSlug: string;
  domain: Domain;
  first: boolean;
  included: boolean;
  oneClick?: Promise<OneClickDns | null> | null;
  note: string;
}) {
  const [viewing, setViewing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const stands = domainStatus(domain, included);
  return (
    <SettingRow label={<span className="font-mono font-normal wrap-anywhere">{domain.domain}</span>} description={domainLine(domain)}>
      {/* One child: on phones its state and buttons go under its name, as a row. */}
      <div className="flex items-center gap-2">
        <Badge variant={stands.variant}>
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          {stands.label}
        </Badge>
        {!done(domain) && (
          <Button
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            onClick={() => setViewing(true)}
            className="border-highlight-foreground/25 bg-highlight font-semibold text-highlight-foreground hover:bg-highlight/70 hover:text-highlight-foreground dark:border-highlight-foreground/25 dark:bg-highlight dark:hover:bg-highlight/70"
          >
            View DNS records<span className="sr-only"> for {domain.domain}</span>
          </Button>
        )}
        <DomainMenu projectSlug={projectSlug} domain={domain} first={first} included={included} onRemove={() => setRemoving(true)} />
      </div>
      <RecordsDialog projectSlug={projectSlug} domain={domain} included={included} oneClick={oneClick} open={viewing} onOpenChange={setViewing} />
      <RemoveDialog projectSlug={projectSlug} domain={domain.domain} note={note} open={removing} onOpenChange={setRemoving} />
    </SettingRow>
  );
}

const actionsId = (domain: string) => `email-domain-actions-${domain}`;

/** A domain's ⋯ menu: a test email from the first (as replies go), and removing it. */
function DomainMenu({ projectSlug, domain, first, included, onRemove }: { projectSlug: string; domain: Domain; first: boolean; included: boolean; onRemove: () => void }) {
  return (
    <DropdownMenu>
        <DropdownMenuTrigger render={<Button id={actionsId(domain.domain)} variant="ghost" size="icon-sm" aria-label={`Actions for ${domain.domain}`} />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          {first && included && domain.verified && !domain.error && <TestItem projectSlug={projectSlug} />}
          <DropdownMenuItem variant="destructive" onClick={onRemove}>
            Remove domain
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
  );
}

/** A domain's records, each with its state, to add at its DNS provider; Check DNS checks them now. */
function RecordsDialog({
  projectSlug,
  domain,
  included,
  oneClick,
  open,
  onOpenChange,
}: {
  projectSlug: string;
  domain: Domain;
  included: boolean;
  oneClick?: Promise<OneClickDns | null> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const stands = domainStatus(domain, included);
  const statuses = recordStatuses(domain);
  // Verified, its row loses "View DNS records" with the refresh: focus goes to its ⋯ menu instead.
  const verified = useRef(false);
  // Verified, its return path not found: maybe `rp` holds the team's other records, where it can't go (docs/plan.md, EP3).
  const returnPathTaken = serverRecords(domain) && domain.verified && domain.returnPathMissing;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl" finalFocus={() => (verified.current ? document.getElementById(actionsId(domain.domain)) : true)}>
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <DialogTitle className="leading-snug wrap-anywhere">DNS records for {domain.domain}</DialogTitle>
            <Badge variant={stands.variant}>{stands.label}</Badge>
          </div>
          <DialogDescription>{recordsNote(domain, included)}</DialogDescription>
        </DialogHeader>
        <DnsRecordList records={domain.records.map((record, i) => ({ ...record, status: statuses[i] }))} label={`DNS records for ${domain.domain}`} />
        {returnPathTaken && (
          <p className="text-sm text-muted-foreground">
            Already using rp.{domain.domain} for something else? Leave it: {domain.domain} still sends, signed, without it.
          </p>
        )}
        <DialogFooter className="max-sm:flex-col sm:items-center sm:justify-between">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ClockIcon aria-hidden className="size-3.5 shrink-0 text-highlight-foreground" />
            Changes can take a while; we check again daily.
          </p>
          <div className="flex flex-wrap gap-2">
            {!domain.verified && <OneClickDnsButton link={oneClick} />}
            <CheckButton
              projectSlug={projectSlug}
              domain={domain.domain}
              onVerified={() => {
                verified.current = true;
                onOpenChange(false);
              }}
            />
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What a check by hand found: set up, still sending with its DNS to fix (what to fix), or not found yet. Set up, not only
 * verified: one still sending while its record needs fixing isn't done.
 */
export function checkedToast(domain: string, found: Pick<Domain, "verified" | "error" | "returnPathMissing"> | null | undefined): { kind: "success" | "info"; text: string } {
  // What the check found wrong, verified or not (one it just stopped included), before "not found yet".
  if (found?.error) {
    return { kind: "info", text: `${found.error}.` };
  }
  if (found?.verified && !found.returnPathMissing) {
    return { kind: "success", text: `${domain} is verified` };
  }
  if (found?.verified) {
    return { kind: "info", text: `Your return path record, rp.${domain}, isn't found yet.` };
  }
  return { kind: "info", text: "Not found yet: DNS changes can take a while to show. We check again daily." };
}

function CheckButton({ projectSlug, domain, onVerified }: { projectSlug: string; domain: string; onVerified: () => void }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          let said: ReturnType<typeof checkedToast>;
          try {
            // The domain the dialog shows, not whichever is first when it runs (a stale tab).
            const settings = await trpc.support.checkEmailDomain.mutate({ project: projectSlug, domain });
            said = checkedToast(domain, settings.email?.ownDomain?.domains.find((own) => own.domain === domain));
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          toast[said.kind](said.text);
          // Done: its row shows no records any more, so the dialog closes with the refresh.
          if (said.kind === "success") {
            startTransition(onVerified);
          }
          router.refresh();
        })
      }
    >
      {pending ? "Checking…" : "Check DNS"}
    </Button>
  );
}

function TestItem({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  return (
    <DropdownMenuItem
      onClick={async () => {
        try {
          await trpc.support.testEmailDomain.mutate({ project: projectSlug });
        } catch (error) {
          toast.error(errorMessage(error));
          return;
        }
        // Nothing on the page changes: no refresh.
        toast.success("Test email sent to you");
      }}
    >
      Send a test email
    </DropdownMenuItem>
  );
}

function RemoveDialog({ projectSlug, domain, note, open, onOpenChange }: { projectSlug: string; domain: string; note: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Removed: its row goes, so focus goes to "Add domain".
  const removed = useRef(false);
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next || !pending) && onOpenChange(next)}>
      <AlertDialogContent closeDisabled={pending} finalFocus={() => (removed.current ? document.getElementById(ADD_DOMAIN) : true)}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">Remove {domain}?</AlertDialogTitle>
          <AlertDialogDescription>
            {note} You can remove its records from your DNS; keep forwarding its address if its emails should still land in the Inbox.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                try {
                  // The domain the dialog names, so a stale tab's never removes one moved in since.
                  await trpc.support.removeEmailDomain.mutate({ project: projectSlug, domain });
                } catch (error) {
                  toast.error(errorMessage(error));
                  return;
                }
                toast.success(`${domain} removed`);
                removed.current = true;
                startTransition(() => onOpenChange(false));
                router.refresh();
              })
            }
          >
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const KINDS: { kind: SenderKind; label: string }[] = [
  { kind: "default", label: "Default sender" },
  { kind: "conversations", label: "Conversations (replies)" },
  { kind: "changelog", label: "Changelog" },
  { kind: "feedback", label: "Feedback updates" },
  { kind: "signIn", label: "Sign-in links" },
];

/** Who each kind of email comes from: a row each, its sender and Edit, which opens it to choose name, address and domain. */
function Senders({ projectSlug, projectName, own: given }: { projectSlug: string; projectName: string; own: OwnDomain }) {
  // A sender whose domain is removed or not verified isn't used (ownSender): its row says so, and Use default clears it.
  const own = { ...given, senders: given.senders.filter((sender) => keptFor(given, sender.address)) };
  const domains = own.domains.filter((domain) => domain.verified).map((domain) => domain.domain);
  return (
    <SettingsCard id="senders">
      <SettingRow label={<CardHeading>Senders</CardHeading>} />
      {KINDS.map((kind) => (
        <SenderRow key={kind.kind} projectSlug={projectSlug} {...kind} own={own} stored={given.senders} domains={domains} projectName={projectName} />
      ))}
    </SettingsCard>
  );
}

const named = (name: string | null | undefined, address: string, projectName: string) => `${name || projectName} <${address}>`;

function SenderRow({
  projectSlug,
  kind,
  label,
  own,
  stored,
  domains,
  projectName,
}: {
  projectSlug: string;
  kind: SenderKind;
  label: string;
  own: OwnDomain;
  /** Every sender set, used or not: one not used stays set (it's used again once its domain sends) until cleared here. */
  stored: OwnDomain["senders"];
  /** The project's verified domains, to send from. */
  domains: string[];
  projectName: string;
}) {
  const [editing, setEditing] = useState(false);
  // While it's open: who it would come from, as its fields say.
  const [draft, setDraft] = useState("");
  // Closed by Cancel or Save: focus goes back to its Edit button, unless they've gone on elsewhere while it saved.
  const closed = useRef(false);
  const edit = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editing && closed.current) {
      closed.current = false;
      if (document.activeElement === document.body) edit.current?.focus();
    }
  }, [editing]);
  const current = own.senders.find((sender) => sender.kind === kind);
  // Set, but its domain doesn't send: shown as such, so Use default clears it.
  const unused = current ? null : stored.find((sender) => sender.kind === kind);
  const fallback = own.defaults[kind];
  const useDefault = `Use default (${fallback?.address ?? (kind === "changelog" ? "not sent" : "your Tuti address")})`;
  // The default sender has no default of its own: unset, it shows who its emails come from.
  const shown = current ?? unused ?? (kind === "default" ? fallback : null);
  const text = shown ? `${named(shown.name, shown.address, projectName)}${unused ? " (not in use)" : ""}` : useDefault;
  const close = () => {
    closed.current = true;
    setEditing(false);
  };
  return (
    <div data-slot="setting-row" className={cn("transition-colors first:rounded-t-xl last:rounded-b-xl", editing ? "bg-muted/40" : "hover:bg-muted/40")}>
      <div className="flex flex-col gap-x-5 gap-y-2.5 px-4 py-3.75 @min-[34rem]/settings:flex-row @min-[34rem]/settings:items-center @min-[34rem]/settings:px-5">
        <div className="shrink-0 text-sm @min-[34rem]/settings:basis-48 @min-[34rem]/settings:flex-1">{label}</div>
        {editing ? (
          <span className="truncate text-sm">{draft}</span>
        ) : (
          <div className="flex min-w-0 items-center justify-between gap-3">
            <span className={cn("truncate text-sm", !current && "text-muted-foreground")}>{text}</span>
            <Button ref={edit} variant="outline" size="sm" onClick={() => setEditing(true)} aria-label={`Edit ${label}`}>
              Edit
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <SenderEditor
          projectSlug={projectSlug}
          kind={kind}
          label={label}
          start={current ?? unused ?? fallback}
          custom={kind === "default" || !!(current ?? unused)}
          set={!!(current ?? unused)}
          useDefault={useDefault}
          domains={domains}
          projectName={projectName}
          onFrom={setDraft}
          onClose={close}
        />
      )}
    </div>
  );
}

/** A sender opened: Use default or a custom one (the default sender has no default), its name, address and domain. */
function SenderEditor({
  projectSlug,
  kind,
  label,
  start,
  custom: startCustom,
  set,
  useDefault,
  domains,
  projectName,
  onFrom,
  onClose,
}: {
  projectSlug: string;
  kind: SenderKind;
  label: string;
  /** Who it comes from now: its fields start from it. */
  start: { name: string | null; address: string } | null;
  custom: boolean;
  /** A sender is stored for it: the default sender's can be cleared (Use default), and none is saved unchanged. */
  set: boolean;
  useDefault: string;
  domains: string[];
  projectName: string;
  /** Told who it would come from, as its fields change, for its row's line. */
  onFrom: (from: string) => void;
  onClose: () => void;
}) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const at = start ? start.address.lastIndexOf("@") : -1;
  const startDomain = start?.address.slice(at + 1);
  const [custom, setCustom] = useState(startCustom);
  const [name, setName] = useState(start?.name || projectName);
  const [local, setLocal] = useState(start ? start.address.slice(0, at) : "");
  // A set sender's domain no longer verified: none picked, so a save never moves it to another domain unasked.
  const [domain, setDomain] = useState(startDomain && domains.includes(startDomain) ? startDomain : set ? "" : (domains[0] ?? ""));
  // The default sender unset: its fields show who its emails come from, saved only once changed.
  const [touched, setTouched] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  // Opened: focus on its first control, the Edit button that opened it gone.
  useEffect(() => (form.current?.querySelector<HTMLElement>("input:checked") ?? form.current?.querySelector<HTMLElement>("input"))?.focus(), []);
  const id = `sender-${kind}`;
  const address = `${local.trim()}@${domain}`;
  const from = custom ? named(name.trim(), address, projectName) : useDefault;
  useEffect(() => onFrom(from), [from, onFrom]);
  return (
    <form
      ref={form}
      // Escape cancels; not one meant for the Domain list, whose portaled popup's keys can still reach here through React.
      onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node) && !pending && onClose()}
      onChange={() => setTouched(true)}
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          try {
            // The project's name unchanged: none of its own, so it follows the project's.
            await trpc.support.setEmailSender.mutate({ project: projectSlug, kind, address: custom ? address : null, ...(custom && { name: name.trim() === projectName ? null : name.trim() }) });
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          toast.success(`${label}: ${from}`);
          startTransition(onClose);
          router.refresh();
        });
      }}
      className="flex flex-col gap-4 px-4 pb-4 @min-[34rem]/settings:px-5 @min-[34rem]/settings:pb-5"
    >
      {(kind !== "default" || set) && (
        <Segmented
          name={`${id}-mode`}
          aria-label={`${label}: sender`}
          value={custom ? "custom" : "default"}
          onValueChange={(value) => setCustom(value === "custom")}
          options={[
            { value: "default", label: "Use default" },
            { value: "custom", label: "Custom sender" },
          ]}
        />
      )}
      {custom && (
        <div className="grid gap-3 @min-[40rem]/settings:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.4fr)]">
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Sender name</FieldLabel>
            <Input id={`${id}-name`} value={name} onChange={(event) => setName(event.target.value)} maxLength={100} placeholder={projectName} autoComplete="off" />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-email`}>Sender email</FieldLabel>
            <div className="flex h-9 items-center rounded-lg border border-input bg-card transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-background">
              <input
                id={`${id}-email`}
                value={local}
                // A whole address typed or pasted: its part before the @ kept here and its domain picked, once that's a
                // verified one (splitSenderAddress). Until then the text stays as typed, so the field's check refuses it
                // rather than a different address being saved.
                onChange={(event) => {
                  const split = splitSenderAddress(event.target.value, domains, false);
                  setLocal(split ? split.local : event.target.value);
                  if (split) {
                    setDomain(split.domain);
                  }
                }}
                onBlur={(event) => {
                  const split = splitSenderAddress(event.target.value, domains, true);
                  if (split) {
                    setLocal(split.local);
                    setDomain(split.domain);
                  }
                }}
                required
                pattern="[^@\s]{1,64}"
                title="The part before the @"
                // Room for a whole address pasted (split above); the part before the @ is checked on saving.
                maxLength={320}
                placeholder="support"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className="h-full min-w-0 flex-1 bg-transparent pl-2.5 font-mono text-base outline-none placeholder:text-muted-foreground/75 md:text-sm"
              />
              <span aria-hidden className="pr-2.5 pl-1 font-mono text-sm text-muted-foreground select-none">
                @
              </span>
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-domain`}>Domain</FieldLabel>
            <Select items={Object.fromEntries(domains.map((one) => [one, one]))} value={domain} onValueChange={(value) => {
                if (value) {
                  setDomain(String(value));
                  setTouched(true);
                }
              }}>
              <SelectTrigger id={`${id}-domain`} className="w-full font-mono">
                <SelectValue className="truncate" />
              </SelectTrigger>
              <SelectContent>
                {domains.map((one) => (
                  <SelectItem key={one} value={one} className="font-mono">
                    {one}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          From: <span className="text-foreground/80">{from}</span>
        </p>
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || (kind === "default" && !set && !touched) || (custom && !domain)} focusableWhenDisabled>
            {pending ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </form>
  );
}

type Receiver = MailProvider | "none" | "other";

/**
 * Under the support address: the first domain's address forwarded to it, so emails to it land in the Inbox (its
 * provider's guide, from its MX, until the first email forwarded from it comes).
 */
export function ForwardingRow({ address, receivedAt, receiver }: { address: string; receivedAt: Date | string | null; receiver?: Promise<Receiver> | null }) {
  return (
    <SettingRow
      label="Forwarding"
      description={
        receivedAt ? (
          `Emails to ${address} land in the Inbox. Last one ${timeAgo(new Date(receivedAt))}.`
        ) : (
          <Suspense fallback={<ForwardingGuide address={address} receiver="other" />}>
            <DetectedGuide address={address} receiver={receiver} />
          </Suspense>
        )
      }
      info="At your email provider, forward your address to your support address. Your provider may ask to confirm the forwarding: that email lands in the Inbox."
      inline
    >
      <Badge variant={receivedAt ? "soft" : "outline"}>{receivedAt ? "Forwarded" : "Waiting for an email"}</Badge>
    </SettingRow>
  );
}

function DetectedGuide({ address, receiver }: { address: string; receiver?: Promise<Receiver> | null }) {
  return <ForwardingGuide address={address} receiver={receiver ? use(receiver) : "other"} />;
}

/** How to forward the address: where its domain's email is (from its MX), and that provider's guide. */
function ForwardingGuide({ address, receiver }: { address: string; receiver: Receiver }) {
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return (
    <>
      {receiver === "none" ? `Nothing receives email for ${domain} yet: set up forwarding for it. ` : `Forward ${address} here. `}
      <a
        href={typeof receiver === "object" ? receiver.docs : EMAIL_FORWARDING_DOCS}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
      >
        {typeof receiver === "object" ? `How to forward with ${receiver.name}` : "How to forward it"}
        <ExternalLinkIcon aria-hidden className="size-3" />
      </a>
    </>
  );
}
