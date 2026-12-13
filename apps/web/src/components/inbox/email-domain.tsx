"use client";

import { ExternalLinkIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { Suspense, use, useActionState, useState, useTransition } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { CopyRows, type DnsStatus, DnsRecords, SetupStep, SetupSteps, SetupValue, WaitingNotice } from "@/components/dns-setup";
import { OneClickDnsButton } from "@/components/one-click-dns";
import { errorMessage, useTRPCClient } from "@/components/trpc";
import { UpgradeDialog } from "@/components/upgrade-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SettingBlock, SettingRow } from "@/components/settings-card";
import { timeAgo } from "@/lib/format";
import { keepingFields } from "@/lib/forms";
import { EMAIL_FORWARDING_DOCS, type MailProvider } from "@/lib/mail-providers";
import type { OneClickDns } from "@/server/domain-connect";
import type { UpgradePrompt } from "@/lib/upgrade-prompt";
import { formatDeadline } from "@tuti/shared/dates";

type OwnDomain = {
  /** On the project's plan: once downgraded, a verified address waits, and replies come from the support address. */
  included: boolean;
  address: string | null;
  records: { type: "CNAME"; name: string; value: string }[];
  verified: boolean;
  error: string | null;
  /** Its return path record isn't found: it sends on DKIM alone. */
  returnPathMissing: boolean;
  /** Its record missed: the last day to fix it before it's removed. */
  fixBy?: Date | string | null;
  /** When an email forwarded from the address last came. */
  receivedAt: Date | null;
  /** Every domain the project has, this one first (EP3): the next takes its place when it's removed. */
  domains?: { address: string | null; verified: boolean }[];
};

/** What removing the address leads to: replies from the support address again, or the next of its domains, which takes its place. */
/** The domain of an address the screen shows: what its buttons act on, not whichever is first when they run (a stale tab). */
const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

export function removedNote(own: OwnDomain, supportAddress: string) {
  const next = own.domains?.[1];
  // On a plan without it, from the support address whatever the next one's state.
  if (next?.address && own.included) {
    return next.verified ? `Replies come from ${next.address} instead.` : `${next.address} takes its place: replies come from ${supportAddress} until it's verified.`;
  }
  return `Replies come from ${supportAddress} again.`;
}

const LABEL = "Send from your own address";
const INFO = "Use your company's address, like support@yourcompany.com, instead of your support address: replies come from it, your other emails to users from updates@ its domain, and emails to it land in the Inbox.";

/** The row's line: the address replies come from now, broken anywhere where the row has no room for it (beside a status, on phones). */
const repliesFrom = (address: string) => (
  <>
    Replies come from <span className="wrap-anywhere">{address}</span>.
  </>
);

/** Where the own address stands, in a word or two, on its row: sending first (the plan, its DNS records), then receiving. */
function ownStatus(own: OwnDomain): { label: string; variant: "soft" | "outline" | "destructive" } {
  // The plan first: without it, records in DNS don't change where replies come from.
  if (!own.included) {
    return { label: "Not on your plan", variant: "outline" };
  }
  if (own.error) {
    // Verified with an error: it still sends while its team fixes it (a flattened record), or it's let go.
    return { label: own.verified ? "Fix DNS" : "Not verified", variant: "destructive" };
  }
  if (!own.verified) {
    return { label: "Waiting for DNS", variant: "outline" };
  }
  if (own.returnPathMissing) {
    return { label: "Return path missing", variant: "outline" };
  }
  return own.receivedAt ? { label: "Working", variant: "soft" } : { label: "No email received yet", variant: "outline" };
}

/**
 * Settings → Inbox › Email → Send from your own address (support.setEmailDomain): the team's own address, both
 * ways. One row with "Set up" until there's an address; its steps show once started, and stay while one is set, the
 * row saying where it stands.
 * In steps: the address, then sending emails: they put the CNAMEs it shows in their DNS (each part
 * selectable, with Copy) and check; once
 * verified, replies come from it, and a test email shows it working. Receiving emails: they forward
 * it to the support address at their email provider (its guide, from the domain's MX); the first
 * email forwarded from it shows that works.
 */
export function EmailDomainSettings({
  projectSlug,
  own,
  supportAddress,
  oneClick,
  receiver,
  upgrade,
}: {
  projectSlug: string;
  own: OwnDomain;
  supportAddress: string;
  /** Where the domain's DNS provider can add the records itself, while they're needed. */
  oneClick?: Promise<OneClickDns | null> | null;
  /** Who receives the domain's email (lib/mail-providers.ts), while it isn't forwarded yet. */
  receiver?: Promise<Receiver> | null;
  /** Where the project's plan doesn't include it: what "Set up" says instead of starting (docs/design.md, Interaction). */
  upgrade?: UpgradePrompt | null;
}) {
  if (!own.address) {
    // Its own component: "Set up" starts closed again once an address is removed.
    return <SetUp projectSlug={projectSlug} supportAddress={supportAddress} upgrade={upgrade} />;
  }
  const sending = own.verified && own.included;
  const domain = own.address.slice(own.address.lastIndexOf("@") + 1);
  // Checked together. A failure isn't always theirs (the server's own records, or the provider lost the domain): it
  // says why above them, and they get no status.
  const status: DnsStatus | undefined = own.error ? undefined : own.verified ? "verified" : "pending";
  const done = sending && !own.error && !own.returnPathMissing;
  // Missed: the date it's removed unless the record is fixed.
  const deadline = own.fixBy ? formatDeadline(new Date(own.fixBy)) : null;
  const removal = deadline ? ` Fix it before ${deadline}, or ${domain} is removed.` : "";
  const stands = ownStatus(own);
  return (
    <>
      <SettingRow label={LABEL} description={repliesFrom(sending ? own.address : supportAddress)} info={INFO} inline>
        <Badge variant={stands.variant}>{stands.label}</Badge>
      </SettingRow>
      <SettingBlock className="gap-6">
        <SetupSteps>
          <SetupStep title="Your address" state="done">
            <SetupValue>{own.address}</SetupValue>
          </SetupStep>
          <SetupStep
            title="Sending emails"
            state={done ? "done" : "current"}
            description={
              sending && own.error
                ? `${own.error}. Replies still come from ${own.address} for now.${removal}`
                : sending && own.returnPathMissing
                  ? `Your return path record, rp.${domain}, isn't found: add it as shown. Replies come from ${own.address} meanwhile.`
                  : sending
                    ? `Replies come from ${own.address}, your other emails to users from updates@${domain}. Keep these records at your DNS provider.`
                    : !own.included
                      ? `Your plan doesn't include sending from your own address any more: replies come from ${supportAddress} until it does.${own.error ? ` ${own.error}.${removal}` : deadline ? ` Add its DNS records before ${deadline}, or ${domain} is removed.` : ""}`
                      : own.error
                        ? `${own.error}. Replies come from ${supportAddress} until it's verified again.${removal}`
                        : `Add these ${own.records.length} records at your domain's DNS provider, then check. Until then, replies come from ${supportAddress}.${deadline ? ` Add them before ${deadline}, or ${domain} is removed.` : ""}`
            }
            status={
              <Badge variant={own.error ? "destructive" : own.verified ? "soft" : "outline"}>{own.error ? (own.verified ? "Fix DNS" : "Not verified") : own.verified ? "Verified" : "Waiting for DNS"}</Badge>
            }
            aside={!own.verified && <OneClickDnsButton link={oneClick} />}
          >
            {!own.verified && !own.error && own.included && (
              <WaitingNotice>Waiting for your DNS records. Changes can take a while to show; we check again daily.</WaitingNotice>
            )}
            <DnsRecords
              // Verified without its return path: that record shows as missing.
              records={own.records.map((record) => ({ ...record, status: status === "verified" && own.returnPathMissing && record.name === `rp.${domain}` ? "missing" : status }))}
              label={`DNS records for ${domain}`}
            />
            <div className="flex flex-wrap gap-2">
              {/* Still sending while its DNS needs fixing: checking again is how the team clears it without waiting a day. */}
              {(!own.verified || (sending && (own.error || own.returnPathMissing))) && <CheckButton projectSlug={projectSlug} address={own.address} />}
              {sending && <TestButton projectSlug={projectSlug} />}
            </div>
          </SetupStep>
          <SetupStep
            title="Receiving emails"
            state={own.receivedAt ? "done" : "current"}
            description={
              own.receivedAt ? (
                `Emails to ${own.address} land in the Inbox. Keep forwarding it. Last email received ${timeAgo(new Date(own.receivedAt))}.`
              ) : (
                <Suspense fallback={<ForwardingGuide address={own.address} receiver="other" />}>
                  <DetectedGuide address={own.address} receiver={receiver} />
                </Suspense>
              )
            }
            status={<Badge variant={own.receivedAt ? "soft" : "outline"}>{own.receivedAt ? "Forwarded" : "Waiting for an email"}</Badge>}
          >
            <CopyRows
              label={`Forward ${own.address}`}
              rows={[
                { label: "From", value: own.address, name: "forwarding from" },
                { label: "To", value: supportAddress, name: "forwarding to" },
              ]}
            />
            {!own.receivedAt && (
              <p className="text-sm text-muted-foreground">
                Your provider may ask to confirm the forwarding: that email lands in the Inbox. Then send an email to {own.address} to check: it shows here once it
                arrives.
              </p>
            )}
          </SetupStep>
        </SetupSteps>
        <div className="flex justify-end border-t pt-4">
          <RemoveButton projectSlug={projectSlug} address={own.address} note={removedNote(own, supportAddress)} />
        </div>
      </SettingBlock>
    </>
  );
}

/**
 * No address yet: the row with "Set up", which shows the steps (the address first) under it. On a plan without it the
 * row looks the same, and "Set up" opens the upgrade prompt.
 */
function SetUp({ projectSlug, supportAddress, upgrade }: { projectSlug: string; supportAddress: string; upgrade?: UpgradePrompt | null }) {
  const [started, setStarted] = useState(false);
  const open = started && !upgrade;
  return (
    <>
      <SettingRow label={LABEL} description={repliesFrom(supportAddress)} info={INFO} inline>
        {upgrade && (
          <span id="email-domain-plan" hidden>
            {upgrade.title}
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          {...(upgrade ? { "aria-describedby": "email-domain-plan", "aria-haspopup": "dialog" } : { "aria-expanded": open, "aria-controls": "email-domain-setup" })}
          onClick={() => setStarted(!started)}
        >
          {open ? "Cancel" : "Set up"}
        </Button>
        {upgrade && <UpgradeDialog prompt={upgrade} open={started} onOpenChange={setStarted} />}
      </SettingRow>
      {open && (
        <SettingBlock>
          <div id="email-domain-setup">
            <SetupSteps>
              <SetupStep title="Your address" state="current" description="Your company's address. Your users' replies to it still land in the Inbox.">
                <AddAddressForm projectSlug={projectSlug} />
              </SetupStep>
              <SetupStep title="Sending emails" state="upcoming" description="Your emails to users come from your domain once its DNS records are in." />
              <SetupStep title="Receiving emails" state="upcoming" description="Forward it to your support address, so emails to it land in the Inbox." />
            </SetupSteps>
          </div>
        </SettingBlock>
      )}
    </>
  );
}

type Receiver = MailProvider | "none" | "other";

function DetectedGuide({ address, receiver }: { address: string; receiver?: Promise<Receiver> | null }) {
  return <ForwardingGuide address={address} receiver={receiver ? use(receiver) : "other"} />;
}

/** How to forward the address: where its domain's email is (from its MX), and that provider's guide. */
function ForwardingGuide({ address, receiver }: { address: string; receiver: Receiver }) {
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return (
    <div className="flex flex-col gap-2">
      <p>
        {receiver === "none"
          ? `Nothing receives email for ${domain} yet. Set up a forwarding service for it (Cloudflare Email Routing and ImprovMX are free), and forward ${address}:`
          : `${typeof receiver === "object" ? `${domain}'s email is at ${receiver.name}. There` : "At your email provider"}, forward ${address} to your support address, so emails to it land in the Inbox:`}
      </p>
      <a
        href={typeof receiver === "object" ? receiver.docs : EMAIL_FORWARDING_DOCS}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 self-start font-medium text-foreground underline underline-offset-4"
      >
        {typeof receiver === "object" ? `How to forward with ${receiver.name}` : "How to forward it"}
        <ExternalLinkIcon className="size-3.5" />
      </a>
    </div>
  );
}

function AddAddressForm({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [state, action, pending] = useActionState<{ error?: string }, FormData>(async (_prev, formData) => {
    try {
      await trpc.support.setEmailDomain.mutate({ project: projectSlug, address: String(formData.get("address") ?? "").trim(), first: true });
    } catch (error) {
      return { error: errorMessage(error) };
    }
    // Its records take the form's place.
    router.refresh();
    return {};
  }, {});
  return (
    <form {...keepingFields(action)} className="flex flex-col gap-3 sm:flex-row sm:items-start">
      <Field data-invalid={state.error ? true : undefined} className="flex-1">
        <FieldLabel htmlFor="email-domain-address" className="sr-only">
          Your company&apos;s address
        </FieldLabel>
        <Input id="email-domain-address" name="address" autoFocus type="email" required maxLength={254} placeholder="support@yourcompany.com" autoComplete="off" aria-invalid={state.error ? true : undefined} />
        {state.error && <FieldError>{state.error}</FieldError>}
      </Field>
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? "Adding…" : "Use this address"}
      </Button>
    </form>
  );
}

/**
 * What a check by hand found: set up, still sending with its DNS to fix (what to fix), or not found yet. Set up, not only
 * verified: one still sending while its record needs fixing isn't done.
 */
export function checkedToast(
  address: string,
  own: { verified: boolean; error: string | null; returnPathMissing: boolean } | null | undefined,
): { kind: "success" | "info"; text: string } {
  // What the check found wrong, verified or not (one it just stopped included), before "not found yet".
  if (own?.error) {
    return { kind: "info", text: `${own.error}.` };
  }
  if (own?.verified && !own.returnPathMissing) {
    return { kind: "success", text: `${address} is verified` };
  }
  if (own?.verified) {
    const domain = address.slice(address.lastIndexOf("@") + 1);
    return { kind: "info", text: `Your return path record, rp.${domain}, isn't found yet: add it as shown.` };
  }
  return { kind: "info", text: "Not found yet: DNS changes can take a while to show. We check again daily." };
}

function CheckButton({ projectSlug, address }: { projectSlug: string; address: string }) {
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
            said = checkedToast(address, (await trpc.support.checkEmailDomain.mutate({ project: projectSlug, domain: domainOf(address) })).email?.ownDomain);
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          toast[said.kind](said.text);
          // When it was checked, and what it found.
          router.refresh();
        })
      }
    >
      {pending ? "Checking…" : "Check DNS"}
    </Button>
  );
}

function TestButton({ projectSlug }: { projectSlug: string }) {
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          try {
            await trpc.support.testEmailDomain.mutate({ project: projectSlug });
          } catch (error) {
            toast.error(errorMessage(error));
            return;
          }
          // Nothing on the page changes: no refresh.
          toast.success("Test email sent to you");
        })
      }
    >
      {pending ? "Sending…" : "Send a test email"}
    </Button>
  );
}

function RemoveButton({ projectSlug, address, note }: { projectSlug: string; address: string; note: string }) {
  const trpc = useTRPCClient();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="destructive" disabled={pending} />}>Remove address</AlertDialogTrigger>
      <AlertDialogContent closeDisabled={pending}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">Stop sending from {address}?</AlertDialogTitle>
          <AlertDialogDescription>
            {note} You can remove its records from your DNS; keep forwarding the address if its emails should still land in
            the Inbox.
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
                  await trpc.support.removeEmailDomain.mutate({ project: projectSlug, domain: domainOf(address) });
                } catch (error) {
                  toast.error(errorMessage(error));
                  return;
                }
                toast.success(`${address} removed`);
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
