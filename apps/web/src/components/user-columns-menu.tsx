"use client";

import { Columns3Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/** Users' Columns (owners and admins): which of the users' properties the table shows; a new one goes last. */
export function UserColumnsMenu({
  projectSlug,
  columns,
  properties,
}: {
  projectSlug: string;
  columns: string[];
  /** Each by its name, and as the team calls it. */
  properties: { name: string; label: string }[];
}) {
  const router = useRouter();
  const client = useTRPCClient();
  // Each save sends the whole list: one at a time (the page's queue), each with the list as picked when it goes, so two
  // ticks in a row both end up saved.
  const inOrder = useInOrder();
  // Shown as picked while it saves; back to what's saved if it fails.
  const [picked, setPicked] = useState(columns);
  const latest = useRef(columns);
  // What the server has: the page's read, then each save it took. A failed save goes back to it.
  const accepted = useRef(columns);
  const [saved, setSaved] = useState(columns);
  const [, startTransition] = useTransition();
  // Ticks not saved yet (for the queue, and for rendering): while there are, a new read (the first one's refresh) isn't
  // what the next goes from, nor what's shown (a queued tick's mark stays).
  const unsaved = useRef(0);
  const [saving, setSaving] = useState(0);
  if (saved !== columns) {
    setSaved(columns);
    if (saving === 0) {
      setPicked(columns);
    }
  }
  // A new read (the refresh after the last save, or someone else's): the next tick goes from it.
  useEffect(() => {
    if (unsaved.current === 0) {
      latest.current = columns;
      accepted.current = columns;
    }
  }, [columns]);

  const toggle = (name: string, on: boolean) => {
    const next = on ? [...latest.current.filter((column) => column !== name), name] : latest.current.filter((column) => column !== name);
    latest.current = next;
    unsaved.current++;
    setSaving((count) => count + 1);
    setPicked(next);
    startTransition(async () => {
      const result = await inOrder(() => {
        const sent = latest.current;
        return client.project.update.mutate({ project: projectSlug, userColumns: sent }).then(
          () => {
            accepted.current = sent;
          },
          (error: unknown) => {
            // Back to what the server has before the next queued save goes, so it can't save what this one was refused
            // (nor undo an earlier one it took).
            latest.current = accepted.current;
            throw error;
          },
        );
      })
        .then(
          () => ({ error: undefined }),
          (error: unknown) => ({ error: errorMessage(error, "Couldn't reach Tuti. Try again.") }),
        )
        .finally(() => {
          unsaved.current--;
          setSaving((count) => count - 1);
        });
      if (result.error) {
        toast.error(result.error);
        setPicked(latest.current);
        return;
      }
      router.refresh();
    });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
        <Columns3Icon />
        Columns
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Properties shown</DropdownMenuLabel>
          {properties.map(({ name, label }) => (
            <DropdownMenuCheckboxItem key={name} checked={picked.includes(name)} onCheckedChange={(on) => toggle(name, on)} closeOnClick={false}>
              <span className="min-w-0 break-all">{label}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
