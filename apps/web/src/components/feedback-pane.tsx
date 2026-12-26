import { type Doc, isEmptyDoc } from "@tuti/content";
import type { MediaUrls } from "@tuti/content/media";
import { mediaStorage } from "@tuti/shared/storage";
import { RichText } from "@tuti/content/react";
import { ArrowLeftIcon, ArrowUpRightIcon, XIcon } from "lucide-react";
import Link from "@/components/link";

import { CommentForm } from "@/components/comment-form";
import { MovePostSelect } from "@/components/move-post-select";
import { PostEtaSelect, PostOwnerSelect } from "@/components/post-planning";
import { Property, PostVoters } from "@/components/post-sidebar";
import { PostStatusSelect } from "@/components/post-status-select";
import { buttonVariants } from "@/components/ui/button";
import { SampleBadge } from "@/components/sample-badge";
import { TagChips } from "@/components/tag-chips";
import { asking, timeAgo } from "@/lib/format";
import { storedPropertyFormats } from "@/lib/property-formats";
import { serverCaller } from "@/server/trpc/server";

/**
 * Feedback's pane: the post a row opened (`number`), beside the list, to triage without leaving it. Its
 * description, its properties (as on its page), its voters and a reply as the team; "Open full page" for
 * the rest. `close` is the list without it.
 */
export async function FeedbackPane({ projectSlug, number, close }: { projectSlug: string; number: number; close: string }) {
  // A number past what a post's can be (a mistyped address) is no post, not an error.
  const pane = number <= 2_147_483_647 ? await (await serverCaller()).posts.pane({ project: projectSlug, number }) : null;
  const post = pane?.post;
  if (!post) {
    return (
      <p className="text-sm text-muted-foreground">
        There&apos;s no post #{number} here.{" "}
        <Link href={close} scroll={false} className="underline underline-offset-4">
          Back to the list
        </Link>
      </p>
    );
  }
  const { boards, team, voters, emails, toEmail, total, askingProperty } = pane!;
  const formats = storedPropertyFormats(pane!.propertyFormats);
  const doc = post.doc as Doc;
  return (
    // The app's scroll padding clears its toolbar; leave a small gap when brought into view.
    <section aria-label={`Post #${post.number}`} data-feedback-pane className="flex scroll-mt-2 flex-col gap-4 text-sm">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Link href={close} scroll={false} aria-label="Close" title="Close (Esc)" className={buttonVariants({ variant: "ghost", size: "icon-sm", className: "-ml-2" })}>
          <ArrowLeftIcon className="lg:hidden" />
          <XIcon className="max-lg:hidden" />
        </Link>
        <span className="min-w-0 flex-1 truncate">
          #{post.number} · {post.board.name}
        </span>
        <Link href={`/app/${projectSlug}/p/${post.number}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          Open full page
          <ArrowUpRightIcon />
        </Link>
      </div>
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold break-words">{post.title}</h2>
        <span className="text-muted-foreground">
          {post.sample && <SampleBadge />} {post.author.name} · {timeAgo(post.createdAt)} · {post.voteCount} {post.voteCount === 1 ? "vote" : "votes"}
          {total !== null && ` · ${asking(total, askingProperty!, formats)}`}
        </span>
      </div>
      {!isEmptyDoc(doc) && <RichText doc={doc} mediaUrls={post.media as MediaUrls | null} className="rich-text compact-text break-words" />}
      {post.merged ? (
        <p className="text-muted-foreground">Merged into another post: open its page to see where.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 border-t pt-4">
            <Property label="Status">
              <PostStatusSelect
                projectSlug={projectSlug}
                number={post.number}
                title={post.title}
                status={post.status}
                emails={emails}
                className="w-full"
              />
            </Property>
            <Property label="Board">
              <MovePostSelect projectSlug={projectSlug} number={post.number} boardSlug={post.board.slug} boards={boards} className="w-full max-w-none" />
            </Property>
            <Property label="Owner">
              <PostOwnerSelect projectSlug={projectSlug} number={post.number} ownerId={post.ownerId} team={team.map((m) => ({ id: m.userId, name: m.name, email: m.email }))} />
            </Property>
            <Property label="ETA">
              <PostEtaSelect projectSlug={projectSlug} number={post.number} eta={post.eta?.toISOString().slice(0, 7) ?? null} status={post.status} />
            </Property>
            {/* Read-only here: picked on the post's page. */}
            {post.tags.length > 0 && (
              <div className="col-span-2">
                <Property label="Tags">
                  <TagChips tags={post.tags} />
                </Property>
              </div>
            )}
          </div>
          <div className="border-t pt-4">
            <PostVoters voters={voters} voteCount={post.voteCount} property={askingProperty} formats={formats} />
          </div>
          <div className="flex flex-col gap-2 border-t pt-4">
            <h3 className="font-medium">Reply</h3>
            {/* Keyed by post: J and K start each one's reply afresh. */}
            <CommentForm
              key={post.id}
              postId={post.id}
              post={{ project: projectSlug, number: post.number }}
              placeholder="Reply as the team…"
              notes
              voters={toEmail}
              uploads={mediaStorage() ? { projectSlug, mediaUrls: {} } : undefined}
            />
          </div>
        </>
      )}
    </section>
  );
}
