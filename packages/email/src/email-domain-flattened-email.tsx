import { Text } from "@react-email/components";

import { Buttons, Eyebrow, Layout, Note, textStyle, Title } from "./layout";

export type FlattenedKind = "CONVERSATIONS" | "CHANGELOG" | "FEEDBACK" | "SIGN_IN";
const KIND_NAMES: Record<FlattenedKind, string> = { CONVERSATIONS: "replies", CHANGELOG: "changelog emails", FEEDBACK: "feedback updates", SIGN_IN: "sign-in emails" };
/** What goes from it, in a few words: "replies and changelog emails", or "your emails" for every kind. */
const kindsOf = (kinds: FlattenedKind[]) =>
  kinds.length === Object.keys(KIND_NAMES).length ? "your emails" : new Intl.ListFormat("en", { type: "conjunction" }).format(kinds.map((kind) => KIND_NAMES[kind]));
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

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
  /** Whether it still sends: its flattened record holds the server's key, and some kind of mail goes from it. */
  sending: boolean;
  /** The kinds of mail that go from it while it sends (EP9's senders); none: the email doesn't say what comes from it. */
  kinds: FlattenedKind[];
  /** Whether every one of `kinds` goes from the support address while it doesn't send, rather than from another of the team's domains. */
  toSupport: boolean;
  /** The project's Settings → Inbox › Email. */
  url: string;
};

/**
 * To a project's owners and admins: its domain's DKIM record is answered flattened, so Tuti can't see whose it is
 * (packages/jobs/src/email-domains.ts). It may still send, and nothing else tells them, so they're told when it's first
 * found and again a day or less before the domain is let go.
 */
export function EmailDomainFlattenedEmail({ projectName, domain, record, date, fixBy, last, sending, kinds, toSupport, url }: FlattenedProps) {
  const what = kindsOf(kinds);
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
        {kinds.length === 0
          ? null
          : sending
            ? `${capital(what)} still come from ${domain} for now.`
            : toSupport
              ? `${capital(what)} come from your support address until it's fixed.`
              : `${capital(what)} don't come from ${domain} until it's fixed.`}
      </Text>
      <Note kind="warn">
        Turn off CNAME flattening for that record before <strong>{fixBy}</strong>. Otherwise {domain} is removed from {projectName}
        {sending && `, and ${what} stop coming from it`}.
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
