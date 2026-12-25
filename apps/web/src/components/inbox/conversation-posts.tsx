"use client";

import type { PostStatus } from "@tuti/db";
import { LinkIcon, PlusIcon, SparklesIcon, XIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { PostPicker, usePostSearch } from "@/components/post-picker";
import { STATUS_LABELS, StatusDot } from "@/components/post-status-badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { errorMessage, useTRPCClient } from "@/components/trpc";

/** The top bar's "More actions" that shows (one on phones, one from tablet width up): "Link a post…" is behind it. */
const moreActions = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="More actions"]')].find((button) => button.checkVisibility());

/** Links a post to the conversation (or unlinks it), saying so, and the page refreshes with it. */
function useLink(projectSlug: string, number: number) {
  const router = useRouter();
  const trpc = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const link = (post: number, linked: boolean, done?: (ok: boolean) => void) =>
    startTransition(async () => {
      const input = { project: projectSlug, number, post };
      const result = await (linked ? trpc.conversations.linkPost.mutate(input) : trpc.conversations.unlinkPost.mutate(input)).then(
        () => ({ error: null }),
        (error: unknown) => ({ error: errorMessage(error, "Couldn't reach Tuti. Try again.") }),
      );
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success(linked ? `Linked to #${post}` : `Unlinked #${post}`);
        router.refresh();
      }
      done?.(!result.error);
    });
  return { pending, link };
}

/**
 * The posts a conversation is about, in its details' Attributes & links: each opens the post or is unlinked; "Looks
 * related": open posts like it (postsLikeConversation), each linked in a click. Another is linked with "Link a post" here
 * or from the top bar's menu (LinkPostButton).
 */
export function ConversationPosts({
  projectSlug,
  number,
  personName,
  posts,
  related,
}: {
  projectSlug: string;
  number: number;
  /** Who the conversation is with: a post they voted for or posted through the AI's card (`byAi`) says so. */
  personName: string;
  posts: { number: number; title: string; status: PostStatus; byAi?: "vote" | "post" }[];
  related: { number: number; title: string; status: PostStatus }[];
}) {
  const { pending, link: save } = useLink(projectSlug, number);
  // Where the keyboard's focus goes once a link or unlink saved and the refreshed list has it: one linked from "Looks
  // related" moves up into the linked posts, so to its Unlink; one unlinked leaves its row, so to the next Unlink (or the
  // one before), else to its Link if it looks related, else to "Link a post" beside the heading (or, with that gone,
  // "More actions", where "Link a post…" is).
  // Only while the focus is still where it was (on the button, or lost with its row) and in the same conversation: not
  // after they've moved on (opened a post, another conversation, hid the details). A failed one leaves it on its button.
  const section = useRef<HTMLDivElement>(null);
  const moved = useRef<{ conversation: number; post: number; linked: boolean; next: number | null; saved: boolean; from: Element | null } | null>(null);
  useEffect(() => {
    const change = moved.current;
    if (!change || change.conversation !== number) {
      moved.current = null;
      return;
    }
    if (pending || !change.saved || posts.some((post) => post.number === change.post) !== change.linked) {
      return;
    }
    moved.current = null;
    const focused = document.activeElement;
    // On the button they pressed, or lost with its row; not once they've moved to anything else, in the card or not.
    if (focused && focused !== document.body && focused !== change.from) {
      return;
    }
    const targets = change.linked
      ? [`[data-unlink="${change.post}"]`]
      : [...(change.next === null ? [] : [`[data-unlink="${change.next}"]`]), `[data-link="${change.post}"]`, ".inbox-link-post"];
    const target = targets.map((selector) => section.current?.querySelector<HTMLButtonElement>(selector)).find(Boolean);
    // Folded (this browser keeps it so), its section opens to show where the focus went.
    const folded = target?.closest("details");
    if (folded) folded.open = true;
    (target ?? moreActions())?.focus();
  }, [pending, posts, number]);

  const link = (post: number, linked: boolean) => {
    const at = posts.findIndex((p) => p.number === post);
    const change = {
      conversation: number,
      post,
      linked,
      next: linked ? null : ((posts[at + 1] ?? posts[at - 1])?.number ?? null),
      saved: false,
      from: document.activeElement,
    };
    moved.current = change;
    save(post, linked, (ok) => {
      if (moved.current === change) {
        moved.current = ok ? { ...change, saved: true } : null;
      }
    });
  };

  const row = (post: { number: number; title: string; status: PostStatus }) => (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <Link href={`/app/${projectSlug}/p/${post.number}`} title={post.title} className="truncate text-[0.8125rem] font-medium hover:underline">
        {post.title}
      </Link>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <StatusDot status={post.status} />
        {STATUS_LABELS[post.status]} · #{post.number}
      </span>
    </span>
  );
  return (
    <div ref={section} className="inbox-posts flex flex-col">
      {/* A region named Linked posts only once there are some. */}
      <section aria-label={posts.length > 0 ? "Linked posts" : undefined} className="flex flex-col gap-1.5 border-t py-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs text-muted-foreground">Linked posts</h3>
          <LinkPostButton projectSlug={projectSlug} number={number} linked={posts.map((post) => post.number)} inline />
        </div>
        {posts.length === 0 ? (
          <p className="text-[0.8125rem] text-muted-foreground">None</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {posts.map((post) => (
              <li key={post.number} className="flex items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {row(post)}
                  {post.byAi && (
                    <span className="flex items-start gap-1 text-xs text-muted-foreground [&>svg]:mt-0.5 [&>svg]:size-3 [&>svg]:shrink-0">
                      <SparklesIcon aria-hidden />
                      <span className="min-w-0 break-words">
                        {post.byAi === "vote" ? "Voted" : "Posted"} by {personName} via the AI
                      </span>
                    </span>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Unlink “${post.title}”`}
                  title="Unlink"
                  data-unlink={post.number}
                  disabled={pending}
                  // Keeps the keyboard's focus while it saves; then it moves on (above).
                  focusableWhenDisabled
                  onClick={() => link(post.number, false)}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Looks related" className="flex flex-col gap-1.5 border-t pt-2.5">
        <h3 className="text-xs text-muted-foreground">Looks related</h3>
        {related.length === 0 ? (
          <p className="text-[0.8125rem] text-muted-foreground">None</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {related.map((post) => (
              <li key={post.number} className="flex items-center gap-2">
                {row(post)}
                <Button
                  variant="ghost"
                  size="xs"
                  className="inbox-related-link border-0 bg-transparent px-0 font-normal text-primary shadow-none [&>svg]:size-3.25"
                  aria-label={`Link “${post.title}”`}
                  data-link={post.number}
                  // Keeps the keyboard's focus while it saves (and after, if it failed).
                  focusableWhenDisabled
                  disabled={pending}
                  onClick={() => link(post.number, true)}
                >
                  <LinkIcon aria-hidden />
                  Link
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * "Link a post…", in the conversation's top bar menu: searches the project's posts (findPostsToLink) as it's typed in,
 * to pick the one this is about (it shows on the post, beside its voters). `linked`: those it's linked to already.
 */
export function LinkPostButton({ projectSlug, number, linked, inline = false }: { projectSlug: string; number: number; linked: number[]; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const { pending, link } = useLink(projectSlug, number);
  const trpc = useTRPCClient();
  const search = usePostSearch((q) => trpc.inbox.findPosts.query({ project: projectSlug, q: q.slice(0, 200) }).catch((error: unknown) => ({ error: errorMessage(error, "Couldn't reach Tuti. Try again.") })));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        search.restart(next);
      }}
    >
      {inline ? (
        <DialogTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              focusableWhenDisabled
              className="inbox-link-post h-6 rounded-md border px-1.5 text-xs font-normal text-muted-foreground [&>svg]:size-3.5"
              aria-label="Link a post to this conversation"
            />
          }
        >
          <PlusIcon /> Link a post
        </DialogTrigger>
      ) : (
        <DropdownMenuItem disabled={pending} onClick={() => { setOpen(true); search.restart(true); }}>
          <LinkIcon /> Link a post…
        </DropdownMenuItem>
      )}
      {/* Opened from "More actions", which closes as it opens: the focus goes back to that button, not to this one
          (hidden in its closed menu). */}
      <DialogContent finalFocus={inline ? undefined : () => moreActions() ?? true}>
        <DialogHeader>
          <DialogTitle>Link a post</DialogTitle>
          <DialogDescription>Pick the post this conversation is about. It shows on the post, beside its voters.</DialogDescription>
        </DialogHeader>
        <PostPicker
          candidates={search.found.filter((post) => !linked.includes(post.number))}
          query={search.query}
          onQueryChange={search.onQueryChange}
          onPick={(post) =>
            link(post.number, true, (ok) => {
              if (ok) {
                search.restart(false);
                setOpen(false);
              }
            })
          }
          disabled={pending}
          searching={search.searching}
        />
      </DialogContent>
    </Dialog>
  );
}
