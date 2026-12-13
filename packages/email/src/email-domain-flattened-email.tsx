import { Text } from "@react-email/components";

import { Buttons, Eyebrow, Layout, Note, textStyle, Title } from "./layout";

type FlattenedProps = {
  projectName: string;
  /** The team's domain, and its DKIM record's name (`tuti._domainkey.<domain>`). */
  domain: string;
  record: string;
  /** When it's let go, as the email says it: "December 20". */
  date: string;
  /** The second email: a day or less before it's let go. */
  last: boolean;
  /** The project's Settings → Inbox › Email. */
  url: string;
};

/**
 * To a project's owners and admins: its domain's DKIM record is answered flattened, so Tuti can't see whose it is
 * (packages/jobs/src/email-domains.ts). It still sends, and nothing else tells them, so they're told when it's first
 * found and again a day or less before the domain is let go.
 */
export function EmailDomainFlattenedEmail({ projectName, domain, record, date, last, url }: FlattenedProps) {
  return (
    <Layout
      preview={`Turn off CNAME flattening for ${record} by ${date}.`}
      footer={<>You get this as an owner or admin of {projectName}, twice at most.</>}
    >
      <Eyebrow>{projectName} · Email</Eyebrow>
      <Title>{last ? `${domain} stops sending on ${date}` : `Turn off CNAME flattening for ${domain}`}</Title>
      <Text style={textStyle}>
        Your DNS provider answers for <strong>{record}</strong> with what it points to, not the record, so we can&apos;t check it&apos;s yours. Replies still come from{" "}
        {domain} for now.
      </Text>
      <Note kind="warn">
        Turn off CNAME flattening for that record by <strong>{date}</strong>. Otherwise {domain} is removed from {projectName}, and replies come from your support address.
      </Note>
      <Buttons href={url} label="Open settings" />
    </Layout>
  );
}

export const emailDomainFlattenedEmail = (props: FlattenedProps) => ({
  subject: props.last ? `${props.domain} stops sending on ${props.date}` : `Turn off CNAME flattening for ${props.domain}`,
  body: <EmailDomainFlattenedEmail {...props} />,
});
