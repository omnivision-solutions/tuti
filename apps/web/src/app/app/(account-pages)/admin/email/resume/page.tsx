import { prisma } from "@tuti/db";
import { resumePause } from "@tuti/jobs";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { ResumeEmailButton } from "@/components/inbox/resume-email";
import { portalAddress } from "@/server/custom-domains";

export const metadata: Metadata = { title: "Resume email" };

/** The operator's link when a project's email is paused (server/email-events.ts). Opening it changes nothing; its button resumes. */
export default async function ResumeEmailPage(props: PageProps<"/app/admin/email/resume">) {
  const { token } = await props.searchParams;
  const pause = typeof token === "string" ? resumePause(token) : null;
  const project =
    pause && (await prisma.project.findUnique({ where: { id: pause.projectId }, select: { name: true, slug: true, emailPausedAt: true, emailPausedReason: true } }));
  if (!project) {
    return <EmptyState title="This link doesn't work any more" description="It's over a year old, or the project is gone." />;
  }
  // Resumed (from here, or by anyone since): its email is on.
  if (!project.emailPausedAt) {
    return <EmptyState title={`${project.name}'s email is on again`} description="Its replies and updates are emailed to its users again." />;
  }
  // The link is for one pause: paused again since, this one's over and the new one sent a link of its own.
  if (project.emailPausedAt.getTime() !== pause.pausedAt.getTime()) {
    return <EmptyState title="This pause is over" description={`${project.name}'s email was paused again since. That pause sent a link of its own.`} />;
  }
  return (
    <ResumeEmailButton
      token={token as string}
      projectName={project.name}
      reason={project.emailPausedReason ?? ""}
      portalUrl={await portalAddress(project.slug)}
    />
  );
}
