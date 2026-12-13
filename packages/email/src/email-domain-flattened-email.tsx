import { Text } from "@react-email/components";

import { Buttons, Eyebrow, Layout, Note, textStyle, Title } from "./layout";

type FlattenedProps = {
  projectName: string;
  /** The team's domain, and its DKIM record's name (`tuti._domainkey.<domain>`). */
  domain: string;
  record: string;
  /** When it's let go, as the email says it: "December 20". */
  date: string;
  /** The moment to fix it before, with its hour in UTC ("8 December 2026, 04:00 UTC"). */
  fixBy: string;
  /** The second email: a day or less before it's let go. */
  last: boolean;
  /** Whether it still sends: its flattened record holds the server's key. */
  sending: boolean;
  /** One of the project's domains after its first (EP3): replies don't come from it, so the email doesn't say where they do. */
  further?: boolean;
  /** The project's Settings → Inbox › Email. */
  url: string;
};

/**
 * To a project's owners and admins: its domain's DKIM record is answered flattened, so Tuti can't see whose it is
 * (packages/jobs/src/email-domains.ts). It may still send, and nothing else tells them, so they're told when it's first
 * found and again a day or less before the domain is let go.
 */
export function EmailDomainFlattenedEmail({ projectName, domain, record, date, fixBy, last, sending, further, url }: FlattenedProps) {
  return (
    <Layout
      label="Inbox"
      preview={`Turn off CNAME flattening for ${record} before ${fixBy}.`}
      footer={<>You get this as an owner or admin of {projectName}, twice at most.</>}
    >
      <Eyebrow>{projectName} · Email</Eyebrow>
      <Title>{subject({ domain, date, last, sending })}</Title>
      <Text style={textStyle}>
        Your DNS provider answers for <strong>{record}</strong> with what it points to, not the record, so we can&apos;t check it&apos;s yours.{" "}
        {further ? null : sending ? `Replies still come from ${domain} for now.` : "Replies come from your support address until it's fixed."}
      </Text>
      <Note kind="warn">
        Turn off CNAME flattening for that record before <strong>{fixBy}</strong>. Otherwise {domain} is removed from {projectName}
        {sending && ", and replies come from your support address"}.
      </Note>
      <Buttons href={url} label="Open settings" />
    </Layout>
  );
}

const subject = ({ domain, date, last, sending }: Pick<FlattenedProps, "domain" | "date" | "last" | "sending">) =>
  !last ? `Turn off CNAME flattening for ${domain}` : sending ? `${domain} stops sending on ${date}` : `${domain} is removed on ${date}`;

export const emailDomainFlattenedEmail = (props: FlattenedProps) => ({
  subject: subject(props),
  body: <EmailDomainFlattenedEmail {...props} />,
});
