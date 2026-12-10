"use client";

import { cn } from "cn";
import { FrownIcon, SmileIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";

import { refusalOr, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const MAX_COMMENT = 500;

/** Counts a help article's view, once per page (from the browser, so link prefetches and most crawlers don't). */
export function ArticleViewCount({ projectSlug, slug }: { projectSlug: string; slug: string }) {
  const client = useTRPCClient();
  useEffect(() => {
    client.readerDocs.view.mutate({ project: projectSlug, slug }).catch(() => {});
  }, [client, projectSlug, slug]);
  return null;
}

/**
 * "Did this answer your question?" at the end of a help article, after a rule: No and Yes as faces in a pill at the row's
 * right (the one picked in the accent); after a "No", what was missing. Two answers, not three: a middle one tells the
 * team nothing to fix.
 */
export function ArticleFeedback({ projectSlug, slug, className }: { projectSlug: string; slug: string; className?: string }) {
  const [step, setStep] = useState<"ask" | "comment" | "thanks">("ask");
  const [picked, setPicked] = useState<boolean | null>(null);
  const [comment, setComment] = useState("");
  const client = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const commentId = useId();
  const t = useTranslations("docs");

  const send = (helpful: boolean, text?: string) =>
    startTransition(async () => {
      const result = await client.readerDocs.answer
        .mutate({ project: projectSlug, slug, helpful, ...(text !== undefined && { comment: text }) })
        .then(() => ({ error: undefined }), (error: unknown) => ({ error: refusalOr(error, "Something went wrong. Try again.") }));
      if (result.error) {
        toast.error(result.error);
        return;
      }
      setPicked(helpful);
      setStep(helpful || text !== undefined ? "thanks" : "comment");
    });

  const face = (helpful: boolean) => (
    <button
      type="button"
      aria-label={helpful ? t("yes") : t("no")}
      title={helpful ? t("yes") : t("no")}
      aria-pressed={picked === helpful}
      // Not `disabled`: that would drop a keyboard reader's focus to the page as the answer goes.
      aria-disabled={pending || picked !== null}
      onClick={() => {
        if (!pending && picked === null) send(helpful);
      }}
      className="grid size-8 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:pointer-events-none aria-pressed:text-primary [&_svg]:size-5"
    >
      {helpful ? <SmileIcon aria-hidden /> : <FrownIcon aria-hidden />}
    </button>
  );

  return (
    <section aria-label={t("didThisAnswer")} className={cn("flex flex-col gap-3 border-t border-divider pt-6", className)}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-sans text-[0.9375rem] font-normal text-muted-foreground">{t("didThisAnswer")}</h2>
        <div className="flex shrink-0 gap-1 rounded-full border border-border p-1">
          {face(false)}
          {face(true)}
        </div>
      </div>
      {step === "comment" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            send(false, comment);
          }}
        >
          <Label htmlFor={commentId}>{t("lookingFor")}</Label>
          <Textarea
            id={commentId}
            value={comment}
            maxLength={MAX_COMMENT}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending || !comment.trim()}>
              {t("send")}
            </Button>
          </div>
        </form>
      )}
      {step === "thanks" && <p className="text-sm text-muted-foreground">{t("thanks")}</p>}
    </section>
  );
}
