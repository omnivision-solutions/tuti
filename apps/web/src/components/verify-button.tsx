"use client";

import { ShieldCheckIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { errorMessage, useTRPCClient } from "@/components/trpc";
import { Button } from "@/components/ui/button";

/** Verify on an article (articles.verify): says what it found, then the panel shows it in the history. */
export function VerifyButton({
  projectSlug,
  slug,
  again = false,
}: {
  projectSlug: string;
  slug: string;
  again?: boolean;
}) {
  const router = useRouter();
  const client = useTRPCClient();
  const [pending, startTransition] = useTransition();
  const verify = () =>
    startTransition(async () => {
      const { error, run } = await client.articles.verify.mutate({ project: projectSlug, slug }).then(
        (run) => ({ run, error: undefined }),
        (error: unknown) => ({ run: undefined, error: errorMessage(error, "Couldn't verify it") }),
      );
      if (!run) {
        toast.error(error);
      } else if (run.state === "failed") {
        toast.error(run.reason);
      } else if (run.state === "running") {
        toast.success("Verifying: it's in the history when it's done");
      } else if (run.state === "done") {
        toast.success(
          run.fix
            ? `Verified: ${run.counts.outdated} out of date, its fix waits for you`
            : run.counts.outdated > 0
              ? run.reason
              : // Nothing shown true or out of date: it couldn't tell, which isn't "nothing out of date".
                run.counts.current === 0
                ? "Couldn't tell from the repository: see what it found"
                : "Verified: nothing out of date",
        );
      } else {
        toast.success(run.reason);
      }
      router.refresh();
    });
  return (
    // The panel's one call to act: large, its shield as in the editor's bar.
    <Button
      size={again ? "sm" : "lg"}
      variant={again ? "outline" : "default"}
      disabled={pending}
      focusableWhenDisabled
      onClick={verify}
    >
      <ShieldCheckIcon aria-hidden />
      {pending ? "Verifying…" : again ? "Verify again" : "Verify"}
    </Button>
  );
}
