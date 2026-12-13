import { prisma } from "@tuti/db";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { FAKE_POSTSHIBA_INBOUND_SECRET } from "@tuti/testkit/postshiba";
import { afterAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailSubdomain, supportAddress } from "@/server/inbound";

import { POST } from "./route";

/** PostShiba's inbox webhook (docs/plan.md, Email providers, EP12), where PROJECT_EMAIL_RECEIVER names it. */

const DOMAIN = "tuti.email";
const postShiba = await startPostShibaFake();
afterAll(() => postShiba.close());

beforeEach(() => {
  for (const [name, value] of Object.entries(postShiba.env)) {
    vi.stubEnv(name, value);
  }
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  vi.stubEnv("PROJECT_EMAIL_RECEIVER", "postshiba");
  vi.stubEnv("POSTSHIBA_INBOUND_SECRET", FAKE_POSTSHIBA_INBOUND_SECRET);
});

const post = async ({ body, headers }: { body: string; headers: Headers }) => {
  const response = await POST(new Request("http://tuti.localhost:3100/api/inbound/email/postshiba", { method: "POST", headers, body }));
  return { status: response.status, body: (await response.json()) as { outcome?: string; error?: string } };
};

async function setup() {
  const project = await createProject(await signUp("Olive Owner"));
  return { project, name: await mailSubdomain(project.id) };
}

const conversations = (projectId: string) =>
  prisma.conversation.findMany({ where: { projectId }, orderBy: { number: "asc" }, include: { messages: { orderBy: { createdAt: "asc" } } } });

test("its webhook is taken as the signed POST is: the raw message fetched by its id, PostShiba's results kept, a reply's plus tag given apart joining its conversation", async () => {
  const { project, name } = await setup();
  const to = `${name}@${DOMAIN}`;
  const first = rawEmail({ from: "Kim Lee <e2e-kim@example.com>", to, subject: "Export broken", body: "It doesn't work." });
  expect(await post(postShiba.inbound({ to, raw: first, auth: { dkim: ["fail", "pass"], dmarc: "fail" } }))).toEqual({ status: 200, body: { outcome: "added" } });
  const [conversation] = await conversations(project.id);
  expect(conversation).toMatchObject({ subject: "Export broken", email: "e2e-kim@example.com" });
  expect(conversation!.messages[0]).toMatchObject({ body: "It doesn't work." });
  // PostShiba's own results, not the message's: DMARC failed, so the address isn't taken as proven.
  expect(await prisma.inboundEmail.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ dkim: "pass", dmarc: "fail" });

  // A reply to `<name>+<token>@`, the tag given apart from the address.
  const reply = rawEmail({ from: "e2e-kim@example.com", to, subject: "Re: Export broken", body: "Still broken." });
  expect(await post(postShiba.inbound({ to, plusTag: conversation!.replyToken, raw: reply }))).toEqual({ status: 200, body: { outcome: "added" } });
  expect((await conversations(project.id)).map((c) => c.messages.length)).toEqual([2]);

  // An address nobody has: PostShiba took the mail already, so it isn't asked to try again.
  expect(await post(postShiba.inbound({ to: `nobody-${name}@${DOMAIN}`, raw: first }))).toEqual({ status: 200, body: { outcome: "no such address" } });
  // A message PostShiba no longer keeps (404): tried again, and logged as gone.
  const gone = postShiba.inbound({ to, raw: first });
  postShiba.received.delete([...postShiba.received.keys()].at(-1)!);
  expect(await post(gone)).toMatchObject({ status: 500, body: { error: "PostShiba no longer has its raw message" } });
  // One PostShiba keeps but no longer holds the raw of (its webhook delivered or gave up): gone too.
  const delivered = postShiba.inbound({ to, raw: first });
  postShiba.drained.set([...postShiba.received.keys()].at(-1)!, "delivered");
  expect(await post(delivered)).toMatchObject({ status: 500, body: { error: "PostShiba no longer has its raw message" } });
  const dead = postShiba.inbound({ to, raw: first });
  postShiba.drained.set([...postShiba.received.keys()].at(-1)!, "dead");
  expect(await post(dead)).toMatchObject({ status: 500, body: { error: "PostShiba no longer has its raw message" } });
  // A key that isn't a team admin's gets no raw message while it's still to be delivered: logged as the key, not as mail gone.
  const unread = postShiba.inbound({ to, raw: first });
  postShiba.received.set([...postShiba.received.keys()].at(-1)!, null);
  expect(await post(unread)).toMatchObject({ status: 500, body: { error: "POSTSHIBA_API_KEY isn't a team admin's" } });
  // Refused outright (a 403): the key too.
  const refused = postShiba.inbound({ to, raw: first });
  postShiba.respond = (method, path) => (method === "GET" && path.includes("/inbound_messages/") ? { status: 403, error: "forbidden" } : undefined);
  onTestFinished(() => {
    postShiba.respond = undefined;
  });
  expect(await post(refused)).toMatchObject({ status: 500, body: { error: "POSTSHIBA_API_KEY isn't a team admin's" } });
});

test("only PostShiba's own requests, and only while it's the receiver; the signed POST stays open beside it", async () => {
  const { project, name } = await setup();
  const raw = rawEmail({ from: "e2e-kim@example.com", to: `${name}@${DOMAIN}`, subject: "Help" });
  expect(await post(postShiba.inbound({ to: `${name}@${DOMAIN}`, raw }, { secret: "another" }))).toMatchObject({ status: 401 });
  expect(await post(postShiba.inbound({ to: `${name}@${DOMAIN}`, raw }, { at: Math.floor(Date.now() / 1000) - 3600 }))).toMatchObject({ status: 401 });

  // The old-form address, whose wildcard MX stays with the receiver it has, still comes in by the signed POST.
  const old = supportAddress(name, DOMAIN);
  expect(await postEmail(rawEmail({ from: "e2e-kim@example.com", to: old, subject: "Old form" }), { recipient: old })).toEqual({ status: 200, body: { outcome: "added" } });
  expect(await conversations(project.id)).toMatchObject([{ subject: "Old form" }]);

  vi.stubEnv("PROJECT_EMAIL_RECEIVER", "");
  vi.stubEnv("POSTSHIBA_INBOUND_SECRET", "");
  expect(await post(postShiba.inbound({ to: `${name}@${DOMAIN}`, raw }))).toMatchObject({ status: 404 });
});
