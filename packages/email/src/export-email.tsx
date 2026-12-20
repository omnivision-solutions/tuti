import { Text } from "@react-email/components";

import { Buttons, Layout, textStyle } from "./layout";
import { Eyebrow, Title } from "./tuti";

type ExportProps = {
  projectName: string;
  /** The export's link in the app (it downloads for the project's owners and admins, signed in). */
  url: string;
};

/** To whoever asked for a project's export (exports.start), once its zip is ready (docs/plan.md, ST30). */
export function ExportEmail({ projectName, url }: ExportProps) {
  return (
    <Layout
      label="Export"
      preview="Download it within 7 days."
      footer={<>You get this because you asked for an export of {projectName}.</>}
    >
      <Eyebrow>{projectName} · Export</Eyebrow>
      <Title>Your export is ready</Title>
      <Text style={textStyle}>
        The zip has {projectName}&apos;s articles and changelog entries as Markdown, and its posts, conversations, users and
        settings as CSV and JSON. The link works for 7 days, signed in as an owner or admin of the project.
      </Text>
      <Buttons href={url} label="Download the export" />
    </Layout>
  );
}

export const exportEmail = (props: ExportProps) => ({
  subject: `Your export of ${props.projectName} is ready`,
  body: <ExportEmail {...props} />,
});
