"use client";

import { CopyIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";

/** Puts `value` on the clipboard, and says so. */
export async function copyText(value: string, said: { copied: React.ReactNode; failed: React.ReactNode } = { copied: "Copied", failed: "Couldn't copy it. Your browser may not allow it here." }) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(said.copied);
  } catch {
    toast.error(said.failed);
  }
}

/** "Copy" for a value the team pastes elsewhere (a DNS record, a rule); `label` names it for screen readers. `wide`: a button that says it in words (an empty list's "Copy portal link"). */
export function CopyButton({ value, label, wide = false }: { value: string; label: string; wide?: boolean }) {
  return (
    <Button
      type="button"
      variant={wide ? "outline" : "ghost"}
      size={wide ? "default" : "xs"}
      aria-label={wide ? undefined : `Copy ${label}`}
      onClick={() => copyText(value)}
    >
      <CopyIcon />
      {wide ? `Copy ${label}` : "Copy"}
    </Button>
  );
}

/** A value shown as itself that copies on a click (an address, an id); `label` names it in the toast. */
export function CopyValue({ value, label, className }: { value: string; label: string; className?: string }) {
  return (
    <button type="button" title={value} aria-description={`Copies the ${label}`} onClick={() => copyText(value, { copied: `Copied the ${label}`, failed: "Couldn't copy it. Your browser may not allow it here." })} className={className}>
      {value}
    </button>
  );
}

/** A value to copy, labelled, in a muted box: a DNS record's host, a rule's target. */
export function CopyField({ label, value, name }: { label: string; value: string; name: string }) {
  return (
    <div className="rounded-lg border">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <CopyButton value={value} label={name} />
      </div>
      <code className="block px-3 py-2 text-sm break-all">{value}</code>
    </div>
  );
}
