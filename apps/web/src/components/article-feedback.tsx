"use client";

import { cn } from "cn";
import { MessageCircleIcon, ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { toast } from "sonner";

import { ContactUsLink, type SupportContact } from "@/components/docs-assistant";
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
 * "Was this page helpful?" at the end of a help article, after a rule: Yes and No as pills (the one picked in the accent),
 * and "Contact us" at the row's right where the project answers messages (`support`); after a "No", what was missing.
 */
export function ArticleFeedback({ projectSlug, slug, support, className }: { projectSlug: string; slug: string; support: SupportContact | null; className?: string }) {
  const [step, setStep] = useState<"ask" | "comment" | "thanks">("ask");
  const [picked, setPicked] = useState<boolean | null>(null);
  const [comment, setComment] = useState("");
  const client = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const commentId = useId();
  const t = useTranslations("docs");
  const answers = useTranslations("answers");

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

  const pill = (helpful: boolean) => (
    <button
      type="button"
      aria-pressed={picked === helpful}
      // Not `disabled`: that would drop a keyboard reader's focus to the page as the answer goes.
      aria-disabled={pending || picked !== null}
      onClick={() => {
        if (!pending && picked === null) send(helpful);
      }}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-[0.8125rem] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground aria-disabled:pointer-events-none",
        "aria-pressed:border-primary aria-pressed:text-primary [&_svg]:size-3.5",
      )}
    >
      {helpful ? <ThumbsUpIcon aria-hidden /> : <ThumbsDownIcon aria-hidden />}
      {helpful ? t("yes") : t("no")}
    </button>
  );

  return (
    <section aria-label={t("wasThisHelpful")} className={cn("flex flex-col gap-3 border-t border-divider pt-6", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-sans text-[0.9375rem] font-medium">{t("wasThisHelpful")}</h2>
          <div className="flex gap-2">
            {pill(true)}
            {pill(false)}
          </div>
        </div>
        {support && (
          <ContactUsLink support={support} className="inline-flex items-center gap-1.5 text-[0.8125rem] text-muted-foreground transition-colors hover:text-foreground">
            <MessageCircleIcon aria-hidden className="size-3.5" />
            {answers("contactUs")}
          </ContactUsLink>
        )}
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
