import { PaneLayout } from "@/components/pane";
import { ReportingMenu } from "@/components/reporting-menu";
import { serverCaller } from "@/server/trpc/server";

/** Reporting: how the help center, the AI answering from it and the inbox did, a page each (`ReportPane`), beside its section pane. */
export default async function ReportingLayout({ children, params }: LayoutProps<"/app/[project]/reporting">) {
  const { project: slug } = await params;
  // The team's only (anyone else: the page's 404), before the menu shows.
  await (await serverCaller()).project.get({ project: slug });
  return (
    <PaneLayout>
      <ReportingMenu slug={slug} />
      {children}
    </PaneLayout>
  );
}
