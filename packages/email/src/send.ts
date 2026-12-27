import { render } from "@react-email/render";
import nodemailer, { type SendMailOptions } from "nodemailer";
import type { ReactElement } from "react";
import { log } from "@tuti/shared";

/** A composed email's parts, for a provider's API that composes the message itself from them (PostShiba's). */
export type EmailParts = {
  from: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Its extra headers, its Message-ID among them. */
  headers: Record<string, string>;
  attachments?: { filename: string; contentType: string; content: Buffer }[];
};

/**
 * Sends a composed email (its raw MIME, CRLF line ends, and its parts) to `to` through a provider's own API, answering
 * with the provider's id for it (a project's email: `emailProvider` in @tuti/jobs).
 */
export type RawSend = (raw: Buffer, to: string[], parts: EmailParts) => Promise<string>;

/** Connections kept for the next emails, at most: at 150 ms a round trip, ten carry the ten emails a second announcements send. */
const KEPT = 10;
/** How long one waits for the next email. Servers hang up on idle ones, Amazon SES after about 10 seconds, some shared ones allow only a few: so not long. */
const KEEP_MS = 5_000;

/** Tuti's own SMTP: SMTP_HOST, SMTP_PORT (default 587), SMTP_USERNAME, SMTP_PASSWORD. */
function smtpOptions() {
  const port = Number(process.env.SMTP_PORT || 587);
  const username = process.env.SMTP_USERNAME;
  return { host: process.env.SMTP_HOST, port, secure: port === 465, auth: username ? { user: username, pass: process.env.SMTP_PASSWORD } : undefined };
}

/** The kept connections to a server under a sign-in: another of either gets its own. */
function keptConnections(options: ReturnType<typeof smtpOptions>) {
  return nodemailer.createTransport({ ...options, pool: true, maxConnections: KEPT, idleTimeout: KEEP_MS });
}
let kept: { settings: string; connections: ReturnType<typeof keptConnections> } | undefined;
/** Emails on their way over kept connections. */
let sending = 0;

/**
 * Sends over a kept connection: a new one costs seven more round trips (TCP, the greeting, EHLO, STARTTLS, TLS, EHLO again,
 * signing in). No email waits for one: past KEPT at once, each opens its own. An email goes again by itself only if the server
 * can't have it: Nodemailer sends it over another connection when a kept one turns out dead before any of its text went, and a
 * refusal for now at MAIL FROM (451 as an idle one ends, or too many messages over it) is asked again on a new one. Any other
 * failure is the caller's, as its fate may not be known.
 */
async function sendOverSmtp(mail: SendMailOptions): Promise<{ response?: string }> {
  const options = smtpOptions();
  const own = () => nodemailer.createTransport(options).sendMail(mail);
  if (sending >= KEPT) {
    return own();
  }
  const settings = JSON.stringify(options);
  if (kept?.settings !== settings) {
    kept?.connections.close();
    kept = { settings, connections: keptConnections(options) };
  }
  sending++;
  try {
    return await kept.connections.sendMail(mail);
  } catch (error) {
    const { command, responseCode = 0 } = error as { command?: string; responseCode?: number };
    if (command === "MAIL FROM" && responseCode >= 400 && responseCode < 500) {
      return await own();
    }
    throw error;
  } finally {
    sending--;
  }
}

/** Whether emails really go out (without SMTP_HOST they're only logged). */
export const emailConfigured = () => !!process.env.SMTP_HOST;

/**
 * Sends an email built from a React Email template. Without SMTP_HOST (local
 * development, installs without email) it's written to the log instead.
 * `replyTo` is where replies go (e.g. the person who sent an invite); `headers` are
 * extra headers (e.g. List-Unsubscribe); `from` replaces EMAIL_FROM (a project's support
 * address, which the SMTP provider must also let it send from); `fromName` names EMAIL_FROM's sender
 * for what it's about ("Tuti AI"); `send` sends it through a provider's API instead of Tuti's own SMTP (a project's email,
 * through its provider: `emailProvider` in @tuti/jobs). Returns the SMTP server's answer to the message (with its
 * id there, e.g. Amazon SES's), or the provider's id for it.
 */
export async function sendEmail({
  to,
  subject,
  body,
  replyTo,
  headers,
  from: sender,
  fromName,
  messageId,
  attachments,
  send,
}: {
  to: string;
  subject: string;
  body: ReactElement;
  replyTo?: string;
  headers?: Record<string, string>;
  from?: string;
  fromName?: string;
  /** Its Message-ID (`<random@domain>`), when replies to it must be recognised; otherwise one is made. */
  messageId?: string;
  /** Files sent with it, as attachments. */
  attachments?: { filename: string; contentType: string; content: Uint8Array }[];
  send?: RawSend;
}): Promise<string | null> {
  const [html, text] = await Promise.all([render(body), render(body, { plainText: true })]);
  if (!emailConfigured()) {
    log.info("Email not sent: SMTP_HOST is not set", { to, subject, text });
    return null;
  }
  // The sender must be an address the SMTP provider lets this install use, so there's no default.
  const from = sender ?? process.env.EMAIL_FROM;
  if (!from) {
    throw new Error('EMAIL_FROM is not set (e.g. "Acme Feedback <feedback@example.com>")');
  }
  const mail = {
    from: !sender && fromName ? renamed(from, fromName) : from,
    to,
    subject,
    html,
    text,
    replyTo,
    headers,
    messageId,
    ...(attachments?.length && { attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.content) })) }),
  };
  if (send) {
    // Composed as the SMTP path would send it, then handed over whole.
    const { message, envelope, messageId: id } = (await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" }).sendMail(mail)) as {
      message: Buffer;
      envelope: { to: string[] };
      messageId: string;
    };
    // Its Message-ID as composed (ours, or the one Nodemailer made), so its events find it whoever composes it again.
    return send(message, envelope.to, { from: mail.from, subject, html, text, replyTo, headers: { ...headers, "Message-ID": id }, attachments: mail.attachments });
  }
  return (await sendOverSmtp(mail)).response ?? null;
}

/** An email's HTML and plain text, rendered as sendEmail renders them (a provider's bulk send takes them once for many). */
export async function renderEmail(body: ReactElement): Promise<{ html: string; text: string }> {
  const [html, text] = await Promise.all([render(body), render(body, { plainText: true })]);
  return { html, text };
}

/** `from` ("Acme <a@example.com>", or the bare address) with `name` as its sender's name. */
export function renamed(from: string, name: string): string {
  const address = from.match(/<([^<>]+)>\s*$/)?.[1] ?? from.trim();
  return `"${name}" <${address}>`;
}

/**
 * The Message-ID an email was delivered with, from the SMTP server's answer to it: Amazon SES
 * replaces ours with its own, `<id@email.amazonses.com>` (`<id@REGION.amazonses.com>` outside
 * us-east-1), and answers "250 Ok <id>". Null for other servers, which keep ours.
 */
export function deliveredMessageId(response: string | null, host = process.env.SMTP_HOST ?? ""): string | null {
  return sesMessageId(response?.match(/^250 Ok (\S+)\s*$/i)?.[1], host.match(/^email-smtp(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com$/i)?.[1]?.toLowerCase() ?? "us-east-1");
}

/** The Message-ID Amazon SES in `region` sends with, from its id for the email (its API's `MessageId`, its events' `messageId`). */
export function sesMessageId(id: string | null | undefined, region: string): string | null {
  return id && /^[0-9a-f]+(?:-[0-9a-f]+){5,}$/i.test(id) ? `<${id}@${region === "us-east-1" ? "email" : region}.amazonses.com>` : null;
}
