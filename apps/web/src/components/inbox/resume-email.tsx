import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

/**
 * The operator's page for a paused project: why it was paused, and the button that resumes it. A form posting to the
 * link's route (resume/confirm, its signed token), which comes back here saying what happened.
 */
export function ResumeEmailButton({ token, projectName, reason, portalUrl }: { token: string; projectName: string; reason: string; portalUrl: string }) {
  return (
    <EmptyState
      title={`Resume ${projectName}'s email?`}
      description={`Paused: ${reason}. Look at its portal first: ${portalUrl}. Once resumed, its rates count afresh, and the changelog and post emails it held aren't sent.`}
      action={
        <form method="post" action={`/app/admin/email/resume/confirm?token=${encodeURIComponent(token)}`}>
          <Button type="submit">Resume</Button>
        </form>
      }
    />
  );
}
