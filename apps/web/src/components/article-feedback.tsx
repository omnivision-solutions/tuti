"use client";

import { cn } from "cn";
import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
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

/** "Was this helpful?" at the end of a help article; after a "No", what was missing. */
export function ArticleFeedback({ projectSlug, slug, className }: { projectSlug: string; slug: string; className?: string }) {
  const [step, setStep] = useState<"ask" | "comment" | "thanks">("ask");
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
      setStep(helpful || text !== undefined ? "thanks" : "comment");
    });

  return (
    <section aria-label={t("wasThisHelpful")} className={cn("flex flex-col gap-3", className)}>
      {step === "ask" && (
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-sans text-[0.9375rem] font-semibold">{t("wasThisHelpful")}</h2>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={pending} onClick={() => send(true)} className="font-semibold">
              <ThumbsUpIcon aria-hidden />
              {t("yes")}
            </Button>
            <Button variant="outline" size="sm" disabled={pending} onClick={() => send(false)} className="font-semibold">
              <ThumbsDownIcon aria-hidden />
              {t("no")}
            </Button>
          </div>
        </div>
      )}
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
