import { readFileSync } from "node:fs";

import { prisma } from "@tuti/db";
import { lockProject } from "@tuti/jobs";
import { billingFile } from "@tuti/testkit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { z } from "zod";

import { NEW_BY_EMAIL_PER_HOUR } from "@/lib/spam-reasons";
import { widgetToken } from "@/server/auth/widget-session";
import { parseFrom } from "@/lib/email-from";
import { call } from "@/test/call";
import { actAs, addMember, callerAs, createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";

import { mailSubdomain, supportAddress } from "./inbound";
import { createConversation, updateConversation } from "./operations/conversations";
import { OperationError } from "./operations/define";
import { createGroup, deleteGroup } from "./operations/groups";
import { getSpamSettings, listSpamTestMessages, trySpamFilter, updateSpamSettings } from "./operations/spam";
import { upsertProjectUser } from "./project-users";
import { arrivalOf, lockSpamRules, spamChoices, spamVerdict } from "./spam";
import type { SpamRuleField, SpamRuleMatcher } from "@/lib/spam-rules";
import { widgetStartConversation } from "@/test/widget-messages";

/**
 * Settings → Workflows (docs/plan.md, Inbox automation, W2 and W2b): the block rules and the allowed list through
 * spam.update, and trying a message. Emails as the receiver posts them.
 */

const DOMAIN = "tuti.email";
const FAIL = "spf=fail dkim=fail dmarc=fail";

beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
});
afterEach(() => vi.unstubAllEnvs());

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const to = supportAddress(await mailSubdomain(project.id), DOMAIN);
  const admin = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  actAs(null);
  const projectId = project.id;
  return {
    project,
    projectId,
    owner,
    admin,
    update: (input: z.input<typeof updateSpamSettings.input>) => call(updateSpamSettings, admin, input),
    /** An email from `from` to the project's address, DMARC passed unless said. */
    mail: async (from: string, message: { subject?: string; body?: string; auth?: string; headers?: Record<string, string> } = {}) => {
      expect(await postEmail(rawEmail({ from, to, subject: message.subject, body: message.body, headers: message.headers }), { recipient: to, ...(message.auth && { auth: message.auth }) })).toEqual({
        status: 200,
        body: { outcome: "added" },
      });
    },
    /** The rules as the page lists them, in words, newest first. */
    rules: async () => (await call(getSpamSettings, admin, {})).rules.map((rule) => `${rule.field} ${rule.matcher} ${rule.value}${rule.fromReport ? " (from a report)" : ""}`),
    /** Where each conversation is, by number: "inbox", or in Spam for the filter's reason. */
    filed: async () =>
      (await prisma.conversation.findMany({ where: { projectId }, orderBy: { number: "asc" }, select: { spam: true, spamReason: true } })).map((c) =>
        c.spam ? (c.spamReason ?? "marked") : "inbox",
      ),
  };
}

const rule = (field: SpamRuleField, matcher: SpamRuleMatcher, value: string, appliesTo: "everyone" | "strangers" = "everyone") => ({ field, matcher, value, appliesTo });

test("each kind of rule files a new email, and the conversation keeps which rule", async () => {
  const { projectId, update, mail, filed } = await setup();
  await update({
    addRules: [
      rule("sender_domain", "is", "Spam.example"),
      rule("sender_address", "starts_with", "e2e-noreply@"),
      rule("sender_name", "contains", "facebook"),
      rule("subject", "pattern", "*you won*"),
      rule("body", "ends_with", "unsubscribe here"),
      rule("subject_or_body", "contains", "crypto"),
      rule("sent_to", "is", "sales@acme.example"),
    ],
  });
  await mail("e2e-a@m2.spam.example"); // #1: a subdomain
  await mail("e2e-noreply@strangers.example"); // #2
  await mail("Facebook Support <e2e-b@strangers.example>"); // #3: the display name, any case
  await mail("e2e-c@strangers.example", { subject: "Guess what, YOU WON a prize" }); // #4
  await mail("e2e-d@strangers.example", { body: "Great deals.\nUnsubscribe here" }); // #5
  await mail("e2e-e@strangers.example", { body: "Cryptography homework" }); // #6: not whole words
  await mail("e2e-f@strangers.example", { subject: "Free Crypto!" }); // #7
  await mail("e2e-g@strangers.example", { headers: { Cc: "Sales <sales@acme.example>" } }); // #8: To or Cc
  // #9: an address in a display name isn't where it was sent.
  await mail("e2e-h@strangers.example", { subject: "Hello", headers: { Cc: '"sales@acme.example" <e2e-other@acme.example>' } });
  expect(await filed()).toEqual(["blocked_domain", "rule", "rule", "rule", "rule", "inbox", "rule", "rule", "inbox"]);
  expect((await prisma.conversation.findMany({ where: { projectId }, orderBy: { number: "asc" }, select: { spamPhrase: true } })).map((c) => c.spamPhrase)).toEqual([
    "Sender domain is spam.example",
    "Sender address starts with e2e-noreply@",
    "Sender name contains facebook",
    "Subject matches pattern *you won*",
    "Body ends with unsubscribe here",
    null,
    "Subject or body contains crypto",
    "Sent to is sales@acme.example",
    null,
  ]);
  // A rule on what it says files mail that failed DMARC too (it runs first); a rule on the sender goes by a proven address.
  await mail("e2e-i@strangers.example", { body: "crypto", auth: FAIL }); // #10
  await mail("e2e-j@spam.example", { auth: FAIL }); // #11
  expect((await filed()).slice(9)).toEqual(["rule", "dmarc_failed"]);
});

test("an Everyone rule files anyone, trusted, allowed or marked Not spam; a Strangers-only rule files only those trust doesn't vouch for", async () => {
  const { project, projectId, admin, update, mail, filed } = await setup();
  await update({ addRules: [rule("subject_or_body", "contains", "crypto"), rule("subject_or_body", "contains", "giveaway", "strangers")], allow: ["e2e-kim@friends.example"] });
  const sam = await upsertProjectUser(projectId, "user-42", { name: "Sam", email: "e2e-sam@example.com" });
  const asSam = { token: widgetToken(projectId, sam) };
  expect(await widgetStartConversation(project.slug, asSam, "Do you take crypto?")).toEqual({ number: 1 }); // one of the project's users: Everyone
  expect(await widgetStartConversation(project.slug, asSam, "Join our giveaway")).toEqual({ number: 2 }); // Strangers only: spared
  await mail("e2e-kim@friends.example", { body: "About crypto" }); // #3: an allowed address
  expect(await widgetStartConversation(project.slug, {}, "Buy crypto now", "e2e-typed@strangers.example")).toMatchObject({ number: 4 }); // a signed-out visitor
  await mail("e2e-lee@strangers.example", { body: "A giveaway" }); // #5: a stranger, Strangers only
  expect(await filed()).toEqual(["rule", "inbox", "rule", "rule", "rule"]);
  const words = async (number: number) => (await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number } } })).spamPhrase;
  expect(await words(5)).toBe("Subject or body contains giveaway (strangers only)");

  // Not spam names the rule, which still applies: their next one is filed again.
  expect((await call(updateConversation, admin, { number: 5, spam: false })).notice).toBe("Filed by your rule: Subject or body contains giveaway (strangers only). It still applies.");
  await mail("e2e-lee@strangers.example", { body: "Another giveaway" }); // #6
  expect((await filed())[5]).toBe("rule");
  // Unless an owner or admin removes it with it.
  expect((await call(updateConversation, admin, { number: 6, spam: false, removeRule: true })).notice).toBe("Filed by your rule: Subject or body contains giveaway (strangers only). It's removed.");
  await mail("e2e-lee@strangers.example", { body: "A third giveaway" }); // #7
  expect((await filed())[6]).toBe("inbox");
  await expect(call(updateConversation, admin, { number: 1, spam: false, removeRule: true })).resolves.toMatchObject({ notice: "Filed by your rule: Subject or body contains crypto. It's removed." });
  await expect(call(updateConversation, admin, { number: 3, spam: false, removeRule: true })).rejects.toThrow(new OperationError(409, "no_rule", "That rule was already removed"));
  // Two admins at once: the first takes it out of Spam, the second's "and remove the rule" is refused, not passed over.
  await update({ addRules: [rule("subject_or_body", "contains", "news")] });
  await mail("e2e-lee@strangers.example", { body: "Crypto news" }); // #8
  expect((await filed())[7]).toBe("rule");
  await call(updateConversation, admin, { number: 8, spam: false });
  await expect(call(updateConversation, admin, { number: 8, spam: false, removeRule: true })).rejects.toThrow(
    new OperationError(409, "no_rule", "It's out of Spam already: remove the rule in Settings → Spam filter"),
  );
});

test("a member's Not spam names the rule and can't remove it; once a teammate's mark replaces the filter's reason, no rule is named or offered", async () => {
  const { projectId, admin, update, mail, filed } = await setup();
  const member = await addMember(projectId, "MEMBER");
  actAs(null);
  const asMember = { actor: { kind: "user" as const, userId: member.id }, projectId };
  await update({ addRules: [rule("subject", "contains", "crypto")] });
  await mail("e2e-lee@strangers.example", { subject: "Crypto" }); // #1
  await expect(call(updateConversation, asMember, { number: 1, spam: false, removeRule: true })).rejects.toMatchObject({ status: 403 });
  expect(await filed()).toEqual(["rule"]);
  expect((await call(updateConversation, asMember, { number: 1, spam: false })).notice).toBe("Filed by your rule: Subject contains crypto. It still applies: an owner or admin can remove it.");
  // Marked as spam by hand afterwards: the rule's words left on it are no reason any more.
  await call(updateConversation, admin, { number: 1, spam: true });
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number: 1 } } });
  expect(await spamChoices(prisma, conversation, true)).toMatchObject({ removesRule: null });
  expect((await call(updateConversation, admin, { number: 1, spam: false })).notice).toBeUndefined();
  await expect(call(updateConversation, admin, { number: 1, spam: true }).then(() => call(updateConversation, admin, { number: 1, spam: false, removeRule: true }))).rejects.toThrow(
    new OperationError(409, "no_rule", "That rule was already removed"),
  );
  expect(await prisma.spamRule.count({ where: { projectId } })).toBe(1);
});

test("a rule on the sender's name reads a signed-in account's name; Strangers only skips one of the project's users", async () => {
  const { projectId, update } = await setup();
  await update({ addRules: [rule("sender_name", "contains", "giveaway", "strangers")] });
  // A Tuti account nobody vouched for isn't trusted: its name is checked.
  const stranger = await signUp("Big Giveaway");
  actAs(null);
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, stranger.id))).toMatchObject({ spam: true, reason: "rule", phrase: "Sender name contains giveaway (strangers only)" });
  // One of the project's own users with such a name is trusted, so spared.
  const fan = await upsertProjectUser(projectId, "user-77", { name: "Giveaway Fan", email: "e2e-fan@example.com" });
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, fan))).toMatchObject({ spam: false, check: "trusted" });
});

test("a rule on a reader group files a proven user in it now: not one outside it, nor one unproven; an unknown group is refused, a deleted one matches nobody", async () => {
  const { projectId, admin, update, rules, mail, filed } = await setup();
  await prisma.readerGroup.create({ data: { projectId, key: "abusers", name: "Abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] } });
  const refused = (input: Parameters<typeof update>[0], message: string) => expect(update(input), message).rejects.toMatchObject({ status: 400, code: "invalid_input", message });
  await refused({ addRules: [rule("in_group", "is", "nobody")] }, "There's no group “nobody”: add it in Settings → User data first");
  await refused({ addRules: [rule("in_group", "contains", "abusers")] }, "Pick “is” for a group");
  await refused({ addRules: [rule("in_group", "is", "abusers", "strangers")] }, "A group's users aren't strangers: pick Everyone");
  await update({ addRules: [rule("in_group", "is", "abusers")] });

  const abuser = await upsertProjectUser(projectId, "user-1", { name: "Abe", email: "e2e-abe@example.com", properties: { plan: "abuse" } });
  const fan = await upsertProjectUser(projectId, "user-2", { name: "Fan", email: "e2e-fan@example.com", properties: { plan: "pro" } });
  // Signed in: theirs is checked, and the rule files them; one outside the group is trusted as the project's user.
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, abuser))).toMatchObject({ spam: true, reason: "rule", phrase: "User in group is abusers" });
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, fan))).toMatchObject({ spam: false, check: "trusted" });
  // By email where DMARC passed, as their user; not where it failed.
  await mail("e2e-abe@example.com"); // #1
  await mail("e2e-fan@example.com"); // #2
  expect(await filed()).toEqual(["rule", "inbox"]);
  // A second, ordinary Tuti account with their address is still them, signed in or by email.
  const second = await signUp("Abe again", "e2e-abe@example.com");
  actAs(null);
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, second.id))).toMatchObject({ spam: true, reason: "rule", phrase: "User in group is abusers" });
  await mail("e2e-abe@example.com"); // #3
  expect(await filed()).toEqual(["rule", "inbox", "rule"]);
  // But only the oldest of the project's users with the address, as the card beside it shows: a newer one in the group doesn't file a Tuti account.
  await upsertProjectUser(projectId, "user-3", { email: "e2e-fan@example.com", properties: { plan: "abuse" } });
  await prisma.ssoIdentity.updateMany({ where: { projectId, externalId: "user-3" }, data: { createdAt: new Date(Date.now() + 60_000) } });
  const fanAccount = await signUp("Fan again", "e2e-fan@example.com");
  actAs(null);
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, fanAccount.id))).toMatchObject({ spam: false });
  // Unproven, whoever Tuti took them for: no group.
  expect(await spamVerdict(prisma, { projectId, address: null, userId: abuser, proven: false })).toMatchObject({ spam: false });
  // In the group since: filed now.
  await upsertProjectUser(projectId, "user-2", { properties: { plan: "abuse" } });
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, fan))).toMatchObject({ spam: true, reason: "rule" });

  // The group deleted: its rule stays listed, matching nobody, and can be removed.
  await prisma.readerGroup.delete({ where: { projectId_key: { projectId, key: "abusers" } } });
  expect(await rules()).toEqual(["in_group is abusers"]);
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, abuser))).toMatchObject({ spam: false, check: "trusted" });
  // A new group of that name never takes the key the rule names, so the rule doesn't come back to file its users.
  expect((await call(createGroup, admin, { name: "Abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] })).key).toBe("abusers-2");
  expect(await spamVerdict(prisma, await arrivalOf(prisma, projectId, abuser))).toMatchObject({ spam: false, check: "trusted" });
  const [{ id }] = (await call(getSpamSettings, admin, {})).rules;
  await update({ removeRules: [id] });
  expect(await rules()).toEqual([]);
});

test("check 1: a rule on the address files everyone, an allowed address or Not spam included; an allowed address, or an owner's Not spam, beats a rule on its domain and a member's doesn't", async () => {
  const { projectId, admin, update, mail, filed } = await setup();
  const member = await addMember(projectId, "MEMBER");
  actAs(null);
  const asMember = { actor: { kind: "user" as const, userId: member.id }, projectId };
  await update({ addRules: [rule("sender_address", "starts_with", "e2e-noreply"), rule("sender_domain", "ends_with", ".corp.example")], allow: ["e2e-noreply-forms@relay.example", "e2e-ann@mail.corp.example"] });
  await mail("e2e-noreply-forms@relay.example"); // #1: allowed, still filed by the address's rule
  await mail("e2e-ann@mail.corp.example"); // #2: the allowed address beats its domain's rule
  await mail("e2e-noreply@a.example"); // #3
  await mail("e2e-kim@x.corp.example"); // #4
  await mail("e2e-lee@y.corp.example"); // #5
  expect(await filed()).toEqual(["rule", "inbox", "rule", "rule", "rule"]);
  // An owner's Not spam on the address's rule names it: it still applies.
  expect((await call(updateConversation, admin, { number: 3, spam: false })).notice).toBe("Filed by your rule: Sender address starts with e2e-noreply. It still applies.");
  // On the domain's rule, an owner's lets that sender through; a member's isn't kept.
  expect((await call(updateConversation, admin, { number: 4, spam: false })).notice).toBe("Your rule “Sender domain ends with .corp.example” still applies. e2e-kim@x.corp.example is let through from now on.");
  expect((await call(updateConversation, asMember, { number: 5, spam: false })).notice).toBe(
    "Your rule “Sender domain ends with .corp.example” still applies: an owner or admin can let e2e-lee@y.corp.example through.",
  );
  await mail("e2e-noreply@a.example"); // #6
  await mail("e2e-kim@x.corp.example"); // #7
  await mail("e2e-lee@y.corp.example"); // #8
  expect((await filed()).slice(5)).toEqual(["rule", "inbox", "rule"]);
});

test("rules through spam.update: added and removed by ID, the same rule once, block and allow as rules and the allowed list, and a removed rule's next mail arrives", async () => {
  const { admin, update, mail, filed, rules } = await setup();
  const added = await update({ addRules: [rule("sender_domain", "is", "@Junk.example"), rule("subject", "contains", "Facebook Admin")], block: [" E2E-Kim@Spam.example "], allow: ["e2e-forms@relay.example"] });
  expect(added).toMatchObject({ allowed: ["e2e-forms@relay.example"] });
  expect(await rules()).toEqual(expect.arrayContaining(["sender_domain is junk.example", "subject contains Facebook Admin", "sender_address is e2e-kim@spam.example"]));
  expect(await rules()).toHaveLength(3);
  // The same rule however it's written is one.
  await update({ addRules: [rule("subject", "contains", "facebook-ADMIN"), rule("sender_domain", "is", "JUNK.example")], block: ["junk.example"] });
  expect(await rules()).toHaveLength(3);
  await mail("e2e-kim@spam.example"); // #1
  await mail("e2e-lee@m2.junk.example"); // #2
  expect(await filed()).toEqual(["blocked_address", "blocked_domain"]);

  // Removed by ID: the next mail arrives. One that isn't there, or another project's, is refused and nothing is removed.
  const id = (await call(getSpamSettings, admin, {})).rules.find((r) => r.value === "e2e-kim@spam.example")!.id;
  await expect(update({ removeRules: [id, "cm1norule"] })).rejects.toThrow(new OperationError(404, "not_found", "That rule was already removed"));
  expect(await rules()).toHaveLength(3);
  await update({ removeRules: [id] });
  await mail("e2e-kim@spam.example"); // #3
  // Allowing a blocked domain removes its rule; `remove` takes it off the allowed list again.
  expect(await update({ allow: ["junk.example"] })).toMatchObject({ allowed: ["e2e-forms@relay.example", "junk.example"] });
  expect(await rules()).toEqual(["subject contains Facebook Admin"]);
  await mail("e2e-lee@m2.junk.example"); // #4
  expect((await filed()).slice(2)).toEqual(["inbox", "inbox"]);
  // Blocking it again takes it off the allowed list: on one at a time.
  expect(await update({ block: ["junk.example"] })).toMatchObject({ allowed: ["e2e-forms@relay.example"] });
  expect(await update({ remove: ["@junk.example", "e2e-forms@relay.example"] })).toMatchObject({ allowed: [] });
  expect(await rules()).toEqual(["subject contains Facebook Admin"]);
});

test("spam.update refuses a rule whose value can't match as asked, a free-mail domain, an entry sent twice, and more than the filter holds", { timeout: 60_000 }, async () => {
  const { update } = await setup();
  // The router names the field a bad input is about too (`field`, for a form to show it there): status, code and message are the check.
  const refused = async (input: Parameters<typeof update>[0], message: string) => expect(update(input), message).rejects.toMatchObject({ status: 400, code: "invalid_input", message });
  await refused({ addRules: [rule("sender_domain", "is", "com")] }, "Enter a domain, like acme.example");
  await refused({ addRules: [rule("sender_domain", "is", "mail.gmail.com")] }, "Anyone can get an address at mail.gmail.com, so it isn't blocked: block its addresses");
  await refused({ addRules: [rule("sender_address", "is", "kim@")] }, "Enter an address, like kim@acme.example");
  await refused({ addRules: [rule("subject", "contains", "!!!")] }, "Add a word");
  await refused({ addRules: [rule("body", "pattern", "*?*")] }, "Add something besides * and ?");
  await refused({ addRules: [rule("subject", "pattern", "＊")] }, "Add something besides * and ?");
  await refused({ addRules: [rule("subject", "pattern", `*${"a".repeat(100)}`)] }, "Keep a pattern under 100 characters");
  // Counted as it's matched, folded: 10 characters that fold into 180.
  await refused({ addRules: [rule("body", "pattern", `*${"ﷺ".repeat(10)}*`)] }, "Keep a pattern under 100 characters");
  await refused({ addRules: [rule("subject", "is", "   ")] }, "Enter a value");
  // "@" alone is nothing once a domain's "@" goes, and would match every sender.
  await refused({ addRules: [rule("sender_domain", "contains", "@")] }, "Enter a value");
  await refused({ block: ["co.uk"] }, "Enter an address or a domain, like kim@acme.example or acme.example");
  await refused({ block: ["acme.example"], allow: ["Acme.example"] }, "acme.example is there twice: block it, allow it or remove it");
  // An address there is one sender, and a domain anyone uses can still be matched another way, or allowed.
  await update({ addRules: [rule("sender_address", "is", "e2e-kim@gmail.com"), rule("sender_domain", "ends_with", "gmail.com")], allow: ["gmail.com"] });
  // The filter holds 500: adding past it is refused, and removing still works.
  await update({ addRules: Array.from({ length: 100 }, (_, i) => rule("subject", "is", `pitch ${i}`)) });
  for (let batch = 1; batch < 4; batch++) {
    await update({ addRules: Array.from({ length: 100 }, (_, i) => rule("subject", "is", `pitch ${batch * 100 + i}`)) });
  }
  await update({ addRules: Array.from({ length: 98 }, (_, i) => rule("body", "is", `pitch ${i}`)) });
  await expect(update({ addRules: [rule("body", "is", "one too many")] })).rejects.toThrow(new OperationError(409, "too_many", "The filter holds up to 500 rules: remove some first"));
});

test("a project holds 100 pattern rules: the 101st is refused, other matchers aren't", { timeout: 60_000 }, async () => {
  const { update, rules } = await setup();
  await update({ addRules: Array.from({ length: 100 }, (_, i) => rule("subject", "pattern", `*offer ${i}*`)) });
  await expect(update({ addRules: [rule("subject", "pattern", "*one too many*")] })).rejects.toThrow(
    new OperationError(409, "too_many", "The filter holds up to 100 pattern rules: remove some first"),
  );
  await update({ addRules: [rule("subject", "contains", "still fine")] });
  expect(await rules()).toHaveLength(101);
});

test("two admins adding a rule at the same moment both keep theirs, and the same rule sent at once is one", async () => {
  const { update, rules } = await setup();
  await Promise.all(["facebook admin", "free followers", "seo services", "seo services"].map((value) => update({ addRules: [rule("subject_or_body", "contains", value)] })));
  expect((await rules()).sort()).toEqual(["subject_or_body contains facebook admin", "subject_or_body contains free followers", "subject_or_body contains seo services"]);
});

test("adding a group rule while another change to the rules holds their lock waits for it, and both land: no deadlock on the project's row", { timeout: 30_000 }, async () => {
  const { projectId, update, rules } = await setup();
  await prisma.readerGroup.create({ data: { projectId, key: "abusers", name: "Abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] } });
  // Another change to the rules (a report blocking its sender, say) holds their lock.
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holding = prisma.$transaction(
    async (tx) => {
      await lockSpamRules(tx, projectId);
      locked.resolve();
      await release.promise;
      // Its rule's row checks the project's: that waits for whoever holds the project row.
      await tx.spamRule.create({ data: { projectId, field: "subject", matcher: "contains", value: "crypto" } });
    },
    { timeout: 20_000 },
  );
  await locked.promise;
  const adding = update({ addRules: [rule("in_group", "is", "abusers")] });
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%pg_advisory_xact_lock(41%'`;
      expect(waiting).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 50 },
  );
  release.resolve();
  await Promise.all([holding, adding]);
  expect((await rules()).sort()).toEqual(["in_group is abusers", "subject contains crypto"]);
});

test("adding a group rule while a report holds a share of the project's row (its mark) and then takes the rules' lock: both land", { timeout: 30_000 }, async () => {
  const { projectId, update, rules } = await setup();
  await prisma.readerGroup.create({ data: { projectId, key: "abusers", name: "Abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] } });
  // A report: its mark's row checks the project's (a share of it, till commit), then it blocks the sender under the rules' lock.
  const marked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const report = prisma.$transaction(
    async (tx) => {
      await tx.spamSender.create({ data: { projectId, sender: "e2e-lee@strangers.example", blocked: true, byAdmin: true, decidedAt: new Date() } });
      marked.resolve();
      await release.promise;
      await lockSpamRules(tx, projectId);
      await tx.spamRule.create({ data: { projectId, field: "sender_address", matcher: "is", value: "e2e-lee@strangers.example" } });
    },
    { timeout: 20_000 },
  );
  await marked.promise;
  // The group rule takes the rules' lock first; it must not then wait for the report's share of the project's row.
  const adding = update({ addRules: [rule("in_group", "is", "abusers")] });
  await vi.waitFor(async () => expect(await prisma.spamRule.count({ where: { projectId, field: "in_group" } })).toBe(1), { timeout: 10_000, interval: 50 });
  release.resolve();
  await Promise.all([report, adding]);
  expect((await rules()).sort()).toEqual(["in_group is abusers", "sender_address is e2e-lee@strangers.example"]);
});

test("adding a group rule while the group is being deleted waits for the delete and is refused: no deadlock", { timeout: 30_000 }, async () => {
  const { projectId, update, rules } = await setup();
  await prisma.readerGroup.create({ data: { projectId, key: "abusers", name: "Abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] } });
  // groups.delete: the project's row first, then the group's.
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deleting = prisma.$transaction(
    async (tx) => {
      await lockProject(tx, projectId);
      locked.resolve();
      await release.promise;
      await tx.readerGroup.delete({ where: { projectId_key: { projectId, key: "abusers" } } });
    },
    { timeout: 20_000 },
  );
  await locked.promise;
  const adding = update({ addRules: [rule("in_group", "is", "abusers")] });
  const refused = expect(adding).rejects.toMatchObject({ status: 400, message: "There's no group “abusers”: add it in Settings → User data first" });
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect(waiting).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 50 },
  );
  release.resolve();
  await deleting;
  await refused;
  expect(await rules()).toEqual([]);
});

test("a group a spam rule is for can't be deleted; once the rule is removed, it can", async () => {
  const { admin, update } = await setup();
  await call(createGroup, admin, { name: "Abusers", conditions: [{ property: "plan", op: "is", value: "abuse" }] });
  const { rules } = await update({ addRules: [rule("in_group", "is", "abusers")] });
  await expect(call(deleteGroup, admin, { group: "abusers" })).rejects.toMatchObject({ status: 409, message: "Used by a spam rule in Settings → Spam filter; remove it from them first" });
  await update({ removeRules: [rules[0]!.id] });
  expect(await call(deleteGroup, admin, { group: "abusers" })).toEqual({ deleted: "abusers" });
});

test("an address on the allowed list is spared the hourly limit too; a domain on it isn't", { timeout: 60_000 }, async () => {
  const { update, mail, filed } = await setup();
  await update({ allow: ["e2e-forms@relay.example", "relay2.example"] });
  for (let i = 0; i <= NEW_BY_EMAIL_PER_HOUR; i++) {
    await mail("e2e-forms@relay.example");
  }
  expect(await filed()).toEqual(Array(NEW_BY_EMAIL_PER_HOUR + 1).fill("inbox"));
  for (let i = 0; i <= NEW_BY_EMAIL_PER_HOUR; i++) {
    await mail("e2e-forms@relay2.example");
  }
  expect((await filed()).slice(-2)).toEqual(["inbox", "flood"]);
});

test("the blocked list and the phrases from before become rules, and file as they did", async () => {
  const { projectId, rules, mail, filed } = await setup();
  // As the release before kept them: list rows (an allowed one stays where it is, a mark isn't a rule) and phrases.
  await prisma.spamSender.createMany({
    data: [
      { projectId, sender: "e2e-kim@spam.example", blocked: true, byAdmin: true },
      { projectId, sender: "junk.example", blocked: true, byAdmin: true },
      { projectId, sender: "friends.example", blocked: false, byAdmin: true },
    ],
  });
  await prisma.project.update({ where: { id: projectId }, data: { spamPhrases: ["Facebook Admin", "crypto"] } });
  // The migration's copy, run again (the database was made with its table, and nothing to copy then).
  const sql = readFileSync(new URL("../../../../packages/db/prisma/migrations/20261127100000_spam_rules/migration.sql", import.meta.url), "utf8");
  for (const statement of sql.split(";").filter((part) => part.includes("INSERT INTO"))) {
    await prisma.$executeRawUnsafe(statement);
  }
  expect((await rules()).sort()).toEqual([
    "sender_address is e2e-kim@spam.example",
    "sender_domain is junk.example",
    "subject_or_body contains Facebook Admin",
    "subject_or_body contains crypto",
  ]);
  await mail("e2e-kim@spam.example"); // #1
  await mail("e2e-lee@m2.junk.example"); // #2
  await mail("e2e-lee@strangers.example", { subject: "The FACEBOOK admin" }); // #3
  await mail("e2e-ann@friends.example", { subject: "About crypto" }); // #4: allowed, and a rule on what it says files everyone
  await mail("e2e-ann@friends.example", { subject: "Hello" }); // #5: still allowed
  expect(await filed()).toEqual(["blocked_address", "blocked_domain", "rule", "rule", "inbox"]);
});

test("trying a message says what the free checks would do with it and which rule matched, and changes nothing", async () => {
  const { projectId, owner, admin, update } = await setup();
  await update({ block: ["e2e-kim@spam.example"], addRules: [rule("sender_domain", "is", "junk.example"), rule("subject_or_body", "contains", "Facebook Admin")] });
  const rows = () => Promise.all([prisma.conversation.count(), prisma.inboundEmail.count(), prisma.spamSender.count({ where: { projectId } }), prisma.spamRule.count({ where: { projectId } })]);
  const before = await rows();
  const attempt = (sender: string, subject = "", text = "") => call(trySpamFilter, admin, { sender, subject, text });
  expect(await attempt("E2E-Kim@spam.example")).toEqual({ spam: true, aiCheck: false, reason: "blocked_address", why: "your rule “sender address is e2e-kim@spam.example”" });
  expect(await attempt("e2e-lee@m2.junk.example", "Hi")).toEqual({ spam: true, aiCheck: false, reason: "blocked_domain", why: "your rule “sender domain is junk.example”" });
  expect(await attempt("e2e-lee@strangers.example", "Hi", "This is the facebook admin.")).toEqual({
    spam: true,
    aiCheck: false,
    reason: "rule",
    why: "your rule “subject or body contains Facebook Admin”",
  });
  expect(await attempt("e2e-lee@strangers.example", "Hi", "Can I export to CSV?")).toEqual({ spam: false, aiCheck: false, reason: null, why: "no check filed it" });
  // The rule whatever the sender: a teammate is filed by an Everyone rule, and trusted past a Strangers-only one.
  expect(await attempt(owner.email, "facebook admin")).toEqual({ spam: true, aiCheck: false, reason: "rule", why: "your rule “subject or body contains Facebook Admin”" });
  await update({ addRules: [rule("subject", "contains", "invoice", "strangers")] });
  expect(await attempt(owner.email, "Your invoice")).toEqual({
    spam: false,
    aiCheck: false,
    reason: null,
    why: "this sender is trusted: one of your users, a teammate, or someone your team has replied to",
  });
  expect(await attempt("e2e-lee@strangers.example", "Your invoice")).toMatchObject({ spam: true, why: "your rule “subject contains invoice (strangers only)”" });
  await update({ allow: ["e2e-lee@strangers.example"] });
  expect(await attempt("e2e-lee@strangers.example", "Hello")).toEqual({ spam: false, aiCheck: false, reason: null, why: "your lists and marks let this sender through" });
  expect(await rows()).toEqual([before[0], before[1], before[2] + 1, before[3] + 1]);
});

test("Settings' Test a message takes From as a name and an address, and To as where it was sent", async () => {
  const { project, owner, update } = await setup();
  await update({ addRules: [rule("sender_name", "contains", "giveaway"), rule("sent_to", "is", "sales@acme.example")] });
  // As Settings → Spam filter's Test a message sends it: the From line as its name and address, To when given.
  const caller = await callerAs(owner);
  const attempt = (from: string, to = "") => caller.spam.try({ project: project.slug, ...parseFrom(from), to: to ? [to] : [], subject: "Hi", text: "Hello" });
  expect(await attempt('"Big Giveaway" <e2e-win@prizes.example>')).toMatchObject({ spam: true, aiCheck: false, why: "your rule “sender name contains giveaway”" });
  expect(await attempt("e2e-win@prizes.example", "Sales@acme.example")).toMatchObject({ spam: true, aiCheck: false, why: "your rule “sent to is sales@acme.example”" });
  expect(await attempt("Kim <e2e-kim@strangers.example>")).toMatchObject({ spam: false, aiCheck: false, why: "no check filed it" });
  await expect(attempt("Kim <not an address>")).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Enter a valid email address" });
});

test("Test a message lists the newest emails in the Inbox or in Spam as spam.try takes them: From, To, subject, first message and DMARC", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const { project, owner, admin, update, mail } = await setup();
  await update({ addRules: [rule("subject", "contains", "crypto")] });
  await mail("Kim Lee <e2e-kim@strangers.example>", { subject: "Export", body: "How do I export?", headers: { Cc: "Sales <e2e-sales@acme.example>" } }); // #1
  await mail("e2e-b@strangers.example", { subject: "Free crypto", body: "Buy now" }); // #2: Spam, by the rule
  await mail("e2e-lee@strangers.example", { subject: "Again", body: "Hello again" }); // #3
  // One that didn't come by email isn't offered: no From or To to try.
  await call(createConversation, admin, { email: "e2e-api@example.com", body: "From the API" }); // #4
  await mail("Stripe Billing <e2e-x@evil.example>", { subject: "Invoice", body: "Pay now", auth: FAIL }); // #5: Spam, failed DMARC
  const list = async (input: z.input<typeof listSpamTestMessages.input>) => (await call(listSpamTestMessages, admin, input)).messages;
  const inbox = await list({});
  expect(inbox.map((m) => m.number)).toEqual([3, 1]);
  expect(inbox[1]).toMatchObject({ name: "Kim Lee", sender: "e2e-kim@strangers.example", subject: "Export", text: "How do I export?", dmarc: "pass" });
  expect(inbox[1]!.to).toEqual(expect.arrayContaining(["e2e-sales@acme.example"]));
  const spam = await list({ folder: "spam" });
  expect(spam).toMatchObject([
    { number: 5, name: "Stripe Billing", sender: "e2e-x@evil.example", dmarc: "fail" },
    { number: 2, name: "", sender: "e2e-b@strangers.example", subject: "Free crypto", text: "Buy now", dmarc: "pass" },
  ]);
  expect((await list({ q: "export" })).map((m) => m.number)).toEqual([1]);
  // Tried as it came, the forged one goes to Spam again for its DMARC; as a proven sender's, it wouldn't.
  const caller = await callerAs(owner);
  const forged = { project: project.slug, sender: spam[0]!.sender, name: spam[0]!.name, subject: spam[0]!.subject, text: spam[0]!.text };
  expect(await caller.spam.try({ ...forged, dmarc: spam[0]!.dmarc })).toMatchObject({ spam: true, reason: "dmarc_failed" });
  expect(await caller.spam.try(forged)).toMatchObject({ spam: false });
  // Unproven (more than one From), the address isn't taken as the sender's: a rule blocking it doesn't file it, as
  // inbound.ts reads such an email; passed, it does.
  await update({ addRules: [rule("sender_address", "is", "e2e-x@evil.example")] });
  expect(await caller.spam.try({ ...forged, dmarc: "pass" })).toMatchObject({ spam: true, reason: "blocked_address" });
  expect(await caller.spam.try({ ...forged, dmarc: "unproven" })).toMatchObject({ spam: false });
  // Not one the filter still holds (as the Spam view), nor one past the plan's history (Free: 7 days).
  await prisma.conversation.updateMany({ where: { projectId: project.id, number: 2 }, data: { spamHeldAt: new Date() } });
  await prisma.conversation.updateMany({ where: { projectId: project.id, number: 3 }, data: { status: "CLOSED", activeAt: new Date(Date.now() - 10 * 86_400_000), updatedAt: new Date(Date.now() - 10 * 86_400_000) } });
  expect((await list({ folder: "spam" })).map((m) => m.number)).toEqual([5]);
  expect((await list({})).map((m) => m.number)).toEqual([1]);
  // One with no subject is tried with none, as the filter read it (not the conversation's, its body's start).
  await mail("e2e-n@example.com", { subject: "", body: "Buy crypto now" }); // #6: the subject rule didn't file it
  expect((await list({}))[0]).toMatchObject({ number: 6, subject: "", text: "Buy crypto now" });
  // The subject it came with (without Re:), whatever the conversation's says since.
  await mail("e2e-r@example.com", { subject: "Re: Refund", body: "Hello" }); // #7
  await prisma.conversation.updateMany({ where: { projectId: project.id, number: 7 }, data: { subject: "Renamed" } });
  expect((await list({}))[0]).toMatchObject({ number: 7, subject: "Refund" });
  // Every address it was sent to, as the filter's "Sent to" rules read them (inbound_email keeps 50), not 10.
  const cc = Array.from({ length: 15 }, (_, i) => `e2e-cc${i}@example.com`);
  await update({ addRules: [rule("sent_to", "is", "e2e-cc12@example.com")] });
  await mail("e2e-blast@example.com", { subject: "Blast", headers: { Cc: cc.join(", ") } }); // #8: Spam, by the 13th Cc
  const blast = (await list({ folder: "spam" }))[0]!;
  expect(blast.to).toEqual(expect.arrayContaining(cc));
  expect(await caller.spam.try({ project: project.slug, sender: blast.sender, to: blast.to, subject: blast.subject, text: blast.text, dmarc: blast.dmarc })).toMatchObject({ spam: true, reason: "rule" });
  // An address no email check takes is still one the email came to: tried as it is.
  await mail("e2e-odd@example.com", { subject: "Odd", headers: { Cc: "e2e-ops@mail_relay.example.com" } }); // #9
  const odd = (await list({}))[0]!;
  expect(odd.to).toContain("e2e-ops@mail_relay.example.com");
  expect(await caller.spam.try({ project: project.slug, sender: odd.sender, to: odd.to, subject: odd.subject, text: odd.text, dmarc: odd.dmarc })).toMatchObject({ spam: false });
  // A sender no email check takes is still who it came from: tried as it is.
  await mail("e2e-news@mail_relay.example.com", { subject: "News" }); // #10
  const news = (await list({}))[0]!;
  expect(news.sender).toBe("e2e-news@mail_relay.example.com");
  expect(await caller.spam.try({ project: project.slug, sender: news.sender, to: news.to, subject: news.subject, text: news.text, dmarc: news.dmarc })).toMatchObject({ spam: false });
  // One with no inbound_email row (an import's): its person as the Inbox shows them, an account proven.
  const importedId = await upsertProjectUser(project.id, "user-imported", { name: "Ida", email: "e2e-ida@example.com" });
  await prisma.conversation.create({
    data: { projectId: project.id, number: 200, subject: "Imported", origin: "EMAIL", userId: importedId, messages: { create: { projectId: project.id, author: "USER", channel: "EMAIL", body: "From before" } } },
  });
  expect((await list({}))[0]).toMatchObject({ number: 200, sender: "e2e-ida@example.com", to: [], dmarc: "pass", text: "From before" });
  // One of the project's users is one only where DMARC proved the address (as inbound.ts): the team's reply in their
  // conversation (by their account) trusts them then, and not where it didn't, when a Strangers-only rule files them.
  const kimId = await upsertProjectUser(project.id, "user-kim", { name: "Kim", email: "e2e-kim-user@example.com" });
  await prisma.conversation.create({
    data: { projectId: project.id, number: 100, subject: "Hello", origin: "WIDGET", userId: kimId, messages: { create: { projectId: project.id, author: "TEAM", channel: "WIDGET", body: "Hi Kim" } } },
  });
  await update({ addRules: [rule("subject", "contains", "strangers only", "strangers")] });
  const kim = { project: project.slug, sender: "e2e-kim-user@example.com", subject: "Strangers only", text: "Hi" };
  expect(await caller.spam.try({ ...kim, dmarc: "pass" })).toMatchObject({ spam: false });
  expect(await caller.spam.try({ ...kim, dmarc: "none" })).toMatchObject({ spam: true, reason: "rule" });
});

test.each([
  ["removing the rule that filed it", { field: "subject", matcher: "contains", value: "crypto" }, { subject: "Crypto" }, true, "Filed by your rule: Subject contains crypto. It's removed."],
  ["unblocking an address", { field: "sender_address", matcher: "is", value: "e2e-lee@strangers.example" }, {}, false, "e2e-lee@strangers.example is unblocked."],
] as const)("an owner's Not spam %s waits for the rules' lock, as every change to the rules does", { timeout: 30_000 }, async (_what, added, message, removeRule, notice) => {
  const { projectId, admin, update, mail, filed } = await setup();
  await update({ addRules: [rule(added.field, added.matcher, added.value)] });
  await mail("e2e-lee@strangers.example", message); // #1
  expect(await filed()).toEqual([removeRule ? "rule" : "blocked_address"]);
  // Someone else holds the lock (adding a rule in Settings, say).
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holding = prisma.$transaction(
    async (tx) => {
      await lockSpamRules(tx, projectId);
      locked.resolve();
      await release.promise;
    },
    { timeout: 20_000 },
  );
  await locked.promise;
  const removal = call(updateConversation, admin, { number: 1, spam: false, ...(removeRule && { removeRule: true }) });
  // It waits for the lock, in this file's own database (the server is shared).
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%pg_advisory_xact_lock(41%'`;
      expect(waiting).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 50 },
  );
  expect(await prisma.spamRule.count({ where: { projectId } })).toBe(1);
  release.resolve();
  await holding;
  expect((await removal).notice).toBe(notice);
  expect(await prisma.spamRule.count({ where: { projectId } })).toBe(0);
});

test("Not spam on one a phrase filed before the rules names the rule the phrase became, and can remove it", async () => {
  const { projectId, admin, update, mail } = await setup();
  await update({ addRules: [rule("subject_or_body", "contains", "crypto"), rule("subject_or_body", "contains", "bitcoin")] });
  await mail("e2e-lee@strangers.example", { subject: "Crypto" }); // #1
  await mail("e2e-kim@strangers.example", { subject: "Bitcoin" }); // #2
  // As the release before filed them: for a phrase, with the phrase alone.
  await prisma.conversation.update({ where: { projectId_number: { projectId, number: 1 } }, data: { spamReason: "phrase", spamPhrase: "crypto" } });
  await prisma.conversation.update({ where: { projectId_number: { projectId, number: 2 } }, data: { spamReason: "phrase", spamPhrase: "bitcoin" } });
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId, number: 1 } } });
  expect(await spamChoices(prisma, conversation, true)).toMatchObject({ removesRule: "Subject or body contains crypto" });
  expect((await call(updateConversation, admin, { number: 1, spam: false })).notice).toBe("Filed by your rule: Subject or body contains crypto. It still applies.");
  expect((await call(updateConversation, admin, { number: 2, spam: false, removeRule: true })).notice).toBe("Filed by your rule: Subject or body contains bitcoin. It's removed.");
  expect((await call(getSpamSettings, admin, {})).rules.map((r) => r.value)).toEqual(["crypto"]);
});

test("an owner's Not spam unblocks the address from both its Everyone and its Strangers-only rule", async () => {
  const { projectId, admin, update, mail, filed } = await setup();
  await update({ addRules: [rule("sender_address", "is", "e2e-kim@spam.example"), rule("sender_address", "is", "e2e-kim@spam.example", "strangers")] });
  await mail("e2e-kim@spam.example"); // #1
  expect((await call(updateConversation, admin, { number: 1, spam: false })).notice).toBe("e2e-kim@spam.example is unblocked.");
  expect(await prisma.spamRule.count({ where: { projectId } })).toBe(0);
  await mail("e2e-kim@spam.example"); // #2
  expect(await filed()).toEqual(["inbox", "inbox"]);
});
