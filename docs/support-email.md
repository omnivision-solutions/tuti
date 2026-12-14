# Support email

With email on, every project's support inbox has an address of its own: `support@<subdomain>.<domain>`,
where `<subdomain>` comes from the project's URL name when it first gets one (with a number added if
it's taken) and stays the project's for good. Emails to it land in the Inbox as conversations, and so do
emails to `<subdomain>@<domain>`, the address projects will send from next (nothing is sent from it yet). The
team forwards its own support address (like `support@acme.com`) there in its email provider, so its
users keep writing to the address they know.

## For teams

1. In Settings → Inbox › Email, choose **Get a support address** (turning on the widget's Messages
   gets you one too) and copy it.
2. In your email provider, forward your support address to it, keeping the original sender. Most
   providers send a confirmation first; it lands in your Inbox in Tuti. Step by step for Google
   Workspace, Microsoft 365, Zoho Mail, Fastmail, Proton Mail and Cloudflare Email Routing are in the
   help center: [Use your own email address](https://tuti.so/support/help/own-email-address). With your
   own address set (Settings → Inbox › Email → Send from your own address), Receiving emails names your domain's
   provider and links its guide.
3. Send your support address a test email: it shows in the Inbox, and Settings → Inbox › Email says when
   the last email came in (and, for your own address, that it's forwarded).

Mailing lists (like Google Groups) don't work for forwarding: their mail is list mail, which the inbox
ignores along with auto-replies and bounces.

Attachments come with the email: images show in the conversation, other files download under their
name. They're kept in the server's file storage (`MEDIA_S3_*`); without it, the message says how many
weren't kept.

A reply from someone comes back into its conversation when it's sent to the conversation's own
address (replies by email set it as Reply-To) by its person, and their mail passed DMARC; anything
else starts a new conversation. Mail that failed DMARC goes to Spam.

## Automated replies

The AI's answers in a conversation and a workflow's **Reply with set text** are automated replies. They're
emailed like the team's replies (a minute after they're written, unless the person saw them in the widget
first), with these limits, so two machines never answer each other and nobody gets mail they didn't send:

- **Only to a proven address**: one of the project's users (their app gave the address), or a
  conversation whose email passed DMARC (`automatedRepliesEmailed` in `@tuti/jobs`). An address a
  signed-out visitor typed in the widget, or mail with `dmarc=none` or `fail`, gets none by email; the AI
  doesn't take an email conversation it couldn't answer by email, and hands it to the team.
- **Never to Spam**: nothing is emailed in a conversation in Spam, whether a block rule, a report or the
  filter put it there.
- **Marked as automatic**: the email carries `Auto-Submitted: auto-replied` when every message in it is the
  AI's.
- **Automatic mail is never answered**: mail with `Auto-Submitted` (other than `no`), `Precedence: bulk`,
  `junk`, `list` or `auto_reply`, `X-Autoreply` or `X-Autorespond`, Exchange's auto-responses
  (`X-Auto-Response-Suppress` with an out-of-office subject or Exchange's own headers), mail with no sender
  address, a bounce, or Tuti's own mail coming back is dropped before a conversation exists
  (`apps/web/src/lib/email-noise.ts`).
- **5 an hour per conversation** (`AUTOMATED_REPLIES_PER_HOUR` in `apps/web/src/lib/workflows.ts`, not a
  setting): the AI's messages and set replies together. Past it nothing replies, a workflow's **Don't hand
  over** can't keep it, and the conversation goes to the team for the reason "too many automated replies",
  so an auto-responder that gets past the checks above is answered a few times at most.
- **One set reply per conversation**: a workflow's set reply is sent once, whatever triggers it again.
- The AI's answer that **Ask a person** copies into a new conversation was already seen by the reader,
  and is never emailed.
- **Mail to an Inbox that's off** is kept as ignored (reason `inbox_off`) and joins or starts no
  conversation. A sender whose mail passed DMARC and isn't automatic is told once a day that nobody reads
  it (`inbox_off_answered`), up to 20 senders a project a day (`INBOX_OFF_ANSWERS_PER_DAY`), never one
  the spam filter would file or that marked its email as spam; anyone else gets nothing.

## For servers

Email is on with both of these set (see `apps/web/.env.example`):

| Setting | What it is |
| --- | --- |
| `SUPPORT_EMAIL_DOMAIN` | The domain projects' addresses are on (`support@<subdomain>.<domain>`, and `<subdomain>@<domain>`). Mail for it and its subdomains must reach your receiver: an MX record for `<domain>` and a wildcard one, `*.<domain>`. |
| `INBOUND_SECRET` | A random secret (at least 32 characters) the receiver signs each message with. |

The receiver (an SMTP server, a mail provider's inbound hook, a script) posts each message to
`/api/inbound/email`:

- the raw message (RFC 5322, as received) as the request body, up to 25 MB;
- `Tuti-Recipient`: the envelope recipient, the project's address it came to;
- `Tuti-Auth`: the receiver's results, as `spf=<result> dkim=<result> dmarc=<result>` (`pass`, `fail` or
  `none`); without a DMARC check of your own, send `dmarc=none`, and nothing joins an existing
  conversation or matches a user by address. `dmarc=pass` must be for the domain of the From address;
  mail with more than one From header, or more than one address in it, is taken as `dmarc=none`;
- `Tuti-Signature`: `t=<unix seconds>,v1=<HMAC-SHA256, hex>`, keyed with `INBOUND_SECRET`, over
  `<t>.<recipient>.<auth>.<SHA-256 of the body, hex>`, within 5 minutes of the server's clock.

It answers `200` once the message is taken (or ignored as an auto-reply, a bounce or a loop, or refused
over a limit: 500 emails an hour per project), `404` for an address no project has, `401` for a bad
signature, `413` over 25 MB, and `500` when the receiver should try again (a redelivery of the same
message is taken once). A project's mail waiting to be read is capped at 1 GB, and the server's at 20 GB.

**Mail names.** A project's `<subdomain>` (its mail name) is at most 31 characters when it's given: a
longer URL name is cut, never ending in a dash, so `<name>+<reply token>@<domain>` fits the 64
characters mail allows. A few names are never given to a project, since the domain itself needs them:
`abuse`, `postmaster`, `hostmaster`, `webmaster`, `admin`, `administrator`, `security`, `support`,
`info`, `sales`, `noc`, `mailer-daemon`, `noreply` and `no-reply` (role and system addresses, and those a
certificate authority may email to prove who controls the domain), and `dkim` and
`rp`, which the server's DKIM and return-path records will sit under. `<name>@<domain>` takes no mail for any of them (answered as an address nobody has), and a
project given one of them before they were reserved receives only at `support@<name>.<domain>`. To give it
the new form, in one transaction set that row's project to none (the name stays reserved, and the old
address ends) and add a row with a new name for the project.

### Your own server

The worker can receive the mail itself: an SMTP server for the support domain's addresses, off unless
`INBOUND_SMTP_PORT` is set (see `apps/worker/.env.example`).

- **DNS:** point the domain and its subdomains at the worker's host, `<domain> MX 10 <host>` and
  `*.<domain> MX 10 <host>`, and open port 25 to it (map it to `INBOUND_SMTP_PORT` if the worker listens on another).
- **Settings:** the worker needs `SUPPORT_EMAIL_DOMAIN` and `INBOUND_SECRET` (the web app's values)
  and `APP_URL`. Set `INBOUND_SMTP_NAME` to the MX host's name. With `INBOUND_SMTP_TLS_KEY` and
  `INBOUND_SMTP_TLS_CERT` (PEM files), it offers STARTTLS; without them, mail arrives unencrypted.
- **What it does:** it takes mail only for `<anything>@<subdomain>.<domain>` and `<anything>@<domain>`
  (it relays nothing; the app refuses the addresses no project has), checks
  SPF, DKIM and DMARC itself, and posts each message to the app signed with `INBOUND_SECRET`. The
  sending server hears what the app answered: taken, refused (no project has the address, or the
  message is over 25 MB), or "try again later" while the app is down or set up wrong (its email off,
  or a different `INBOUND_SECRET`, which the worker logs), so the sending server retries on its own.
- **Limits:** 100 senders connected at once, 3 from one network (an IPv4 /24 or IPv6 /48), each
  session 10 minutes at most, closed after a minute without a message, and cut off when the message
  it's sending arrives slower than 64 kB in 30 seconds or takes over 3 minutes; 250 MB of mail held at
  once (50 MB from one network), arriving, being checked or being delivered; 100 messages being
  checked at once, 3 from one network, whether their senders are still connected or not; 10 messages
  being posted to the app at once, 2 from one network; 20 recipients per message; SPF, DKIM and DMARC
  checked within 30 seconds: mail whose checks take longer is taken as failing DMARC (spam), unless
  the worker's own DNS isn't answering, when its sender is told to try again later; mail with more
  than 10 DKIM signatures or a header over 1 MB is taken as failing DMARC too. Past them, senders are
  told to come back later or to send the rest separately, as SMTP expects.
- **What the limits don't cover:** they keep a few senders from shutting out everyone else's mail, not
  a determined sender with many networks. Senders on 5 networks each uploading about 0.3 MB/s without
  pause can keep the 250 MB full, and senders on about 34 networks can hold every connection, or every
  place among the messages being checked. Meanwhile other mail is told to try again later, and its
  servers retry it. If that matters to you, put a filtering mail server in front of the worker.

### Amazon SES (tuti.so)

On tuti.so, Amazon SES receives mail for `tuti.email`, and a small Lambda posts it
(`infra/ses-inbound`, which works for any domain verified in SES):

- **The receipt rule** matches the domain itself (its recipient `<domain>`) and every subdomain of it
  (`.<domain>`), scans for spam and viruses, stores each
  message in a private S3 bucket and invokes the Lambda.
- **The Lambda** (`index.mjs`) posts the message once per recipient, with SES's SPF, DKIM and DMARC
  verdicts as `Tuti-Auth`, signed with `INBOUND_SECRET`, and deletes the stored copy once the app
  has it (or has refused it for good). A message SES found a virus in isn't posted.
- **When the app is down**, Lambda tries twice more within minutes; then the invocation goes to a retry
  queue that brings it back every 10 minutes for a day, and after that to a dead-letter queue (kept 14
  days). The app takes a message it already has once, and one that's no longer stored (an earlier try
  posted it) is done with. Anything never posted expires from the bucket after 7 days.

To set it up, verify the domain in SES, then run `infra/ses-inbound/deploy.sh` with AWS credentials and
`SUPPORT_EMAIL_DOMAIN`, `APP_URL` and `INBOUND_SECRET` set. It deploys the stack (`template.yaml`),
uploads the Lambda's code and makes the rule set the active one: SES has one active rule set per
region. Then add an MX record for the domain and a wildcard one, `<domain> MX 10
inbound-smtp.<region>.amazonaws.com` and `*.<domain> MX 10 inbound-smtp.<region>.amazonaws.com`. Replies
go out through SES too, from `*@*.<domain>` and from `*@<domain>` (the address projects send from with
`PROJECT_EMAIL_ON_HOST`, below): the domain's identity covers both, and the API user `infra/ses-sending` makes may
send from any identity in its region.

**Updating a server that receives for `*.<domain>` only**, in this order, since the release before
refuses `<name>@<domain>` for good and the Lambda before drops it: once every web app runs this release,
redeploy `infra/ses-inbound` (its Lambda and its receipt rule, which gains `<domain>`), then add the MX
record for `<domain>` itself (the wildcard doesn't cover the domain). Until then mail to `<name>@<domain>` doesn't arrive, and nothing yet
sends from it. Before the server publishes the DKIM and return-path records, give any project whose mail
name is `dkim` or `rp` a new one, as above (the reserved rows don't move a project that held one already).

#### Projects' email provider

A server says which provider sends its projects' email (replies, "it shipped", portal sign-in links):

- `PROJECT_EMAIL_PROVIDERS` lists the providers set up on it: `ses`, `postshiba`, or both.
- `PROJECT_EMAIL_SENDER` names the one that sends. Unset, it's the only one listed; with both listed it must
  be set.
- `PROJECT_EMAIL_RECEIVER` names where mail to projects' addresses comes in, one of those listed: `ses` (its
  receiving Lambda, which makes the signed POST to `/api/inbound/email`; nothing more to set, and the same as unset,
  which releases before it was accepted need) or `postshiba` (its own webhook, with `POSTSHIBA_INBOUND_SECRET`, below). Unset, mail comes in by that signed POST from whichever receiver
  makes it, SES's Lambda or the worker's own receiver, as before; that address stays
  open with it set too, so mail to the old `support@<name>.<host>` addresses keeps arriving through whichever receiver
  their wildcard MX leads to. The app won't start with it naming a provider that isn't listed, without its secret, or
  with the secret set and it not `postshiba`.
- Each listed provider has its keys under its name: for Amazon SES the `SES_*` settings, for PostShiba the
  `POSTSHIBA_*` ones, in `apps/web/.env.example`. Projects' email goes through the provider's API with them, never over `SMTP_*`.
- `SMTP_*` and `EMAIL_FROM` stay Tuti's own (sign-up, invites, billing). They can be another account
  or another provider altogether, where nothing a project sends reaches them. Set to the same account
  as the provider's keys, the two share its standing: a project's bounces and complaints count
  against the mail people sign in with.

Every listed provider is kept ready, the one that doesn't send too, so changing `PROJECT_EMAIL_SENDER` needs
nothing from teams. The daily check gives each one kept ready the server's own host (on PostShiba, the shared tenant
with its login and the host added and checked; on Amazon SES the host is yours to verify, and the check logs it while
it isn't) and every team's domain on the server's records whose record Tuti finds at its own token: into the project's
own tenant (on PostShiba with its login), signed with the server's key, PostShiba asked for its check, and its return
path set again where the provider gave up on it (it fails while `*.rp.<host>` leads to the sender, and passes once
it's changed with it). A provider listed later, or another account of the same one, gets them the same way. A team
sees one set of records and one state, the sender's; the server logs a domain the sender has verified and a provider
kept ready hasn't. Removing a domain removes it from each. A domain still on a provider's own records stays at that
provider alone: after a change of sender it goes from the default address until it's removed and added again.

With no provider listed, projects' email goes over `SMTP_*`, with no tenants, no email from teams' own
domains, and no bounce and complaint events. The web app and the worker take the same values, and
neither starts with a listed provider that isn't fully set, with a provider's settings while it isn't
listed, with a sender that isn't listed, or with a provider and no `SMTP_HOST` (a server without it
sends no email at all, a provider's included) or no `SUPPORT_EMAIL_DOMAIN` (projects then have no
address of their own, and their email is Tuti's, from `EMAIL_FROM`): nothing is dropped quietly.

With a provider listed, a project's changelog is emailed to its subscribers only from its own domain, once
the provider has it verified (on a plan with `emailDomain` wherever `BILLING_CONFIG` is set, plans sold or assigned): until then its
subscribers stay on the list and nothing is sent to them, the changelog editor and the API say what's
missing, and the portal offers no "Get updates by email" (nor takes new subscribers). With none listed, it goes as before.

**Updating a server that has the `SES_*` settings already**: before the update, add
`PROJECT_EMAIL_PROVIDERS=ses` to the web app and the worker, and give SES's API user its sending first (below). A
release from before ignores it; this one doesn't start without it. Leave
`SMTP_*` as it is until every web app and worker runs this release: the release before still sends
projects' email over it, naming their SES tenants, so moving it to another account first would send
that mail where the tenants don't exist. Afterwards it may point anywhere.

**Updating a server that sends projects' email over SES's SMTP** (`SES_SMTP_*`, the releases before projects' email
went through SES's API). This release sends it with `SendEmail`, as the API user, and no longer reads `SES_SMTP_*`; the
release before keeps sending over the SMTP user while it runs beside this one. With your own AWS credentials, in the
configuration set's region:

1. Before updating, give the API user `ses:SendRawEmail` on the region's identities and the configuration set, a
   policy of its own beside the stack's (deploying the stack now would remove the SMTP user the release before sends
   with):

   ```sh
   aws iam put-user-policy --user-name <API user> --policy-name send-before-stack --policy-document '{
     "Version": "2012-10-17",
     "Statement": [{ "Effect": "Allow", "Action": "ses:SendRawEmail", "Resource": [
       "arn:aws:ses:<region>:<account>:identity/*",
       "arn:aws:ses:<region>:<account>:configuration-set/<configuration set>" ] }]
   }'
   ```

   `infra/ses-sending/deploy.sh` prints the API user's name (`aws cloudformation describe-stacks --stack-name
   tuti-ses-sending` shows it too).
2. Update. Without that policy this release's sends are refused (SES answers that the user isn't allowed), each
   logged and tried again as a failed send is.
3. If the server's own mail (`SMTP_*`: sign-in links, invitations) goes through the same SMTP user, give it an SMTP
   user of its own first, outside the stack: this release's stack has no SMTP user, so any redeploy of it (this step,
   or those below for MAIL FROM and send events) deletes that one, and with it the server's own mail.

   ```sh
   aws iam create-user --user-name <own mail user>
   aws iam put-user-policy --user-name <own mail user> --policy-name send --policy-document '{
     "Version": "2012-10-17",
     "Statement": [{ "Effect": "Allow", "Action": "ses:SendRawEmail", "Resource": [
       "arn:aws:ses:<region>:<account>:identity/<the identity SES verified for EMAIL_FROM>",
       "arn:aws:ses:<region>:<account>:configuration-set/*" ] }]
   }'
   aws iam create-access-key --user-name <own mail user>
   ```

   The identity is the one SES sends `EMAIL_FROM` under: its address, its domain, or a parent domain of it (an address
   at `mail.example.com` sends under a verified `example.com`); `aws sesv2 list-email-identities` lists them. Name it
   (or each, where more than one is verified): the user sends only under that identity, through any configuration set
   its mail goes through, narrower than the stack's SMTP user, which could send as any identity in the region.

   Turn its secret key into an SMTP password ([SES's steps for it](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html#smtp-credentials-convert)),
   set `SMTP_USERNAME` (the key's id) and `SMTP_PASSWORD` on the web app and the worker, and check that a sign-in
   email arrives. Until then, redeploy nothing.

   Then, once every web app and worker runs this release, remove the SMTP user: take `SES_SMTP_*` out of the web app's and
   the worker's settings, delete its keys (`aws iam list-access-keys --user-name <SMTP user>`, then `aws iam
   delete-access-key --user-name <SMTP user> --access-key-id <key id>` for each: CloudFormation won't delete a user
   that has keys), then run `infra/ses-sending/deploy.sh` again, with `APP_URL` as before: it deletes the SMTP user
   and puts the API user's sending in the stack's own policy. Then delete the policy of step 1: `aws iam
   delete-user-policy --user-name <API user> --policy-name send-before-stack`.

#### Sending limits

Changelog emails, the one email sent to a whole list at once, keep within the sending provider's limits: windows of
so many emails a second, an hour or a day, each less the share left for other mail (sign-in links, replies,
notifications), which go out as they come. The limits are the whole server's: every worker shares them, counted in
the database from the changelog emails already sent, so a restart or a deploy starts nothing at zero. A changelog
waits for a window of a second; when a longer one is full, it stops and goes on as room comes.

- **Amazon SES**: its sending rate and its quota for 24 hours, read from SES (`GetAccount`) every few minutes, so a
  raised quota needs no change here. A failed read keeps the last good one (logged); before any, `email.ses`'s limits
  where set, else 10 a second and 40,000 in 24 hours. The same answer gives SES's own count of the last 24 hours, which
  sees the other mail the changelog's count can't (and changelog emails whose entry, subscriber or project was deleted
  since): the day counts it where it's more, corrected for the changelog emails sent since and for the minutes SES's
  count lags. Its readings are kept by AWS account and region, read with STS's `GetCallerIdentity` (no grant needed),
  so keys of another account don't count the old one's sends.
- **`SMTP_*`** (no provider listed): `email.smtp`'s limits, 10 a second and 40,000 in 24 hours unless set.

`email.ses`, `email.postshiba` and `email.smtp` in the config file (`docs/self-hosting.md`) say the share left for other
mail (`otherMailShare`, a tenth unless set); `email.smtp` also holds plain SMTP's limits, which no API reports. Size it for the mail the
count can't see: everything but changelog emails. Add those sections only once no release before this one runs: those
refuse keys they don't know. Until the sending provider's section is set, the older `email.changelogPerSecond` and
`email.changelogPerDay` are still changelog emails' limits, in place of the defaults (now across every worker, not
each), with a warning at start.

**Updating a server on Amazon SES**: before the update, let the API user read the account's limits, a policy of its
own beside the stack's, with your own AWS credentials:

```sh
aws iam put-user-policy --user-name <API user> --policy-name read-limits-before-stack --policy-document '{
  "Version": "2012-10-17",
  "Statement": [{ "Effect": "Allow", "Action": "ses:GetAccount", "Resource": "*" }]
}'
```

Without it, the release paces changelog emails by the config file's limits or the defaults, and logs each failed read.

Once every web app and worker runs it, run `infra/ses-sending/deploy.sh` again (it puts `ses:GetAccount` in the
stack's own policy), then delete that policy: `aws iam delete-user-policy --user-name <API user> --policy-name
read-limits-before-stack`.

When updating to the release that counts SES's own count by account, don't change the sending provider
(`PROJECT_EMAIL_SENDER`) or move SES's keys to another AWS account from 24 hours before the update until 24 hours after
the release before it has stopped running: changelog emails sent before it don't record their account, so they're
counted as the current account's.

#### Sending from `<name>@<domain>`

Projects send from `support@<name>.<domain>` until `PROJECT_EMAIL_ON_HOST=true` is set (on the web app and the
worker alike). Then their email comes from `<name>@<domain>`, replies to a conversation go to
`<name>+<reply token>@<domain>`, and their Message-IDs are on `<domain>`; the Inbox settings show the new
address, and the old one keeps receiving. Set it only once the host itself receives and sends: the MX record
for `<domain>` and the receipt rule's `<domain>` recipient (above), or on your
own server the MX record for `<domain>`. A server that updates without them keeps sending and receiving as before.

A project whose mail name is longer than 31 characters (given before names were cut) or reserved keeps the old
form, and with the setting on the server names those projects in its log each time it starts. A provider that
verifies exact hosts only, and so can't send from `support@<name>.<domain>`, needs the setting, and the server
won't start without it; with such a provider, a project still on the old form has its email refused and logged,
never sent unsigned, until its mail name is changed (as above). Amazon SES and `SMTP_*` send both forms.

#### Sending under tenants by domain

With Amazon SES as the provider, projects' email goes out under SES tenants by the domain it's from:
every project's mail from the support domain shares one tenant (`<configuration set>_shared`), and a
project's mail from its own domain goes under a tenant of its own (`<configuration set>_<project id>`),
made with its first domain, so SES can pause it alone. Each tenant has its own suppression list, of hard
bounces alone: Tuti keeps complaints itself, per project (below), so a complaint about one project's mail
never stops another's to that address. Before a tenant's first email from a domain, the app creates the
tenant and associates the domain's identity and the configuration set with it (SES refuses mail naming a
tenant they aren't associated with); every email is sent through SES's API (`SendEmail`, the message as Tuti
composed it) naming both, and tagged with the project, so its counts and pause rules stay its own on the shared tenant
too. SES's answer gives its id for the email, which SES sends it with as its Message-ID, and which the app keeps for
the email's events. `infra/ses-sending/deploy.sh` makes the topic the configuration set's events go to
(`SES_EVENTS_TOPIC_ARN`) and the user the app's key is for, which may only manage tenants and identities and send
(`ses:SendRawEmail` from the region's identities, naming the configuration set). Removing a team's domain takes it off its project's tenant, and off the one a release
before gave the project (below), before SES deletes it.

The cost, taken knowingly: if SES pauses the shared tenant, every project on the support domain stops
sending. A server selling plans pauses the one project first, on its own counts (below); a server that
doesn't has no such rules and no way to pause one project's email, and takes that cost as it is.

**Updating a server from a tenant per project.** Releases before this one gave every project a tenant
of its own (`<configuration set>-<project id>`, with a dash), suppressing complaints as well as bounces.
This release never sends under those, and carries nothing over from them: whoever runs the server does,
by hand, with their own AWS credentials (`aws sesv2`, in the configuration set's region):

1. Take the release that added `email_block`'s `reason` column first, the one before this, until
   every web app and worker runs it: the steps below write that column, and the release
   before it reads every row as a complaint.
2. Before updating, for each project's tenant (`aws sesv2 list-tenants`; the project's id is after the
   configuration set and the dash; skip a tenant whose project no longer exists, as its rows would refuse the project's key), add what it suppresses to that project's block list:
   `aws sesv2 list-suppressed-destinations --tenant-name <tenant>` (every page), then a row in
   `email_block` per address, lowercase, with `reason` `BOUNCE` or `COMPLAINT` as SES lists it
   (`INSERT … ON CONFLICT ("projectId", "email") DO UPDATE SET "reason" = 'BOUNCE' WHERE EXCLUDED."reason" = 'BOUNCE'`,
   so a bounce's row never turns back into a complaint's). Without it, the shared tenant would send
   again to addresses that complained, and its own list starts empty.
3. Still before updating, for each project's tenant that SES has paused (`aws sesv2 get-tenant
   --tenant-name <tenant>`: its `SendingStatus` is `DISABLED`), pause the project in Tuti: set its
   `emailPausedAt` to now and its `emailPausedReason` to why ("Amazon SES paused this project's email"),
   with `emailPauseToldAt` unset so its owners and admins are told. On the shared tenant SES can't pause
   it alone. A server that doesn't pause email (no plans sold, or no `ownPortal.owner`) can't carry a
   pause over: Tuti ignores the columns there, so decide whether that project's mail should go out
   from the shared tenant at all before updating.
4. Update. Projects' mail moves to the new tenants as it's sent, each set up before its first email
   (the release before, while it still runs beside this one, keeps using its own). Meanwhile a team's
   domain that this release has sent from can't be removed by the release before (it doesn't know the
   new tenant, and SES won't delete a domain a tenant uses): a removal, or the daily check letting one
   go, fails on an old container until every web app and worker runs this release, and succeeds when
   tried again then.
5. As soon as every web app and worker runs this release, check each earlier tenant's `SendingStatus`
   again (as in step 3): SES may have paused one since, while the release before still sent under it, and
   this release won't see it. Pause any such project in Tuti as in step 3. Nothing holds a project's mail
   back in between: one SES pauses during the update can send under its new tenant until this step, so
   run it straight after the update, which keeps that window to the update's own length.
6. Once no release before this one runs anywhere (it would make them again), delete each earlier
   tenant: `aws sesv2 delete-tenant --tenant-name <configuration set>-<project id>`. Nothing waits on
   it meanwhile: removing a team's domain takes it off its earlier tenant too.

#### PostShiba

With `postshiba` listed and sending, projects' email goes through PostShiba's API (`POST /emails`, the email's
parts as Tuti composed them, with every header Tuti sets), under PostShiba tenants by the domain it's from, as on SES:

- **Settings** (web app and worker): `POSTSHIBA_API_KEY` (a Full access key: the server makes tenants, logins and
  domains; a team admin's when `PROJECT_EMAIL_RECEIVER=postshiba`, which reads each received email's raw message), `POSTSHIBA_TEAM_ID` and `POSTSHIBA_CLUSTER_ID` (both on PostShiba's API keys page), and
  `POSTSHIBA_WEBHOOK_SECRET` (below). PostShiba verifies exact hosts only, so it needs `PROJECT_EMAIL_ON_HOST=true`.
- **Tenants**: every project's mail from the default address goes under `tuti-projects`, which holds the server's
  own mail host (`SUPPORT_EMAIL_DOMAIN`); a project's mail from its own domains under `project-<project id>`, made
  with its first one. PostShiba sends through its API only for a tenant with an SMTP login on the cluster, so the
  server makes one for each tenant before its first email (again on another cluster or team, once the settings name
  one); it never keeps the password (it sends through the API alone). Each is found by its slug first, so tenants, logins and the host made by hand are taken as they are.
- **The host's records**: before the first email from the default address, the server adds the host to
  `tuti-projects`, signing with `PROJECT_EMAIL_DKIM_KEY` where it's set, and asks PostShiba to check it; until it
  passes, that email fails and the server logs the records to add. With the key: `tuti._domainkey.<host>` CNAME
  `host.dkim.<host>` (the `*.dkim.<host>` TXT answers it) and `rp.<host>` CNAME PostShiba's return path
  (`rp.postshiba.com`). Without it, PostShiba's own two records, as the log says.
- **Teams' domains** are on the server's own records (above), each given to its project's tenant with the server's
  key; PostShiba checks a domain again only when asked, so the step giving it a key asks it (its `verify`) at each run
  until it passes. PostShiba's API takes 60 domain, login and check calls an hour a key, so the server makes 50 of
  them at most (teams' domains, tenants' logins, the host's checks), whatever `email.domainCallsPerHour` says.
- **Events**: add a webhook endpoint in PostShiba (Webhooks → Add endpoint, scope Team) at
  `<APP_URL>/api/email/events/postshiba`, and set its signing secret as `POSTSHIBA_WEBHOOK_SECRET`. Each listed
  provider's events are read at its own address (`/api/email/events/<provider>`), whichever sends, so a change of
  sender still counts the late bounces and complaints of the one before. `<APP_URL>/api/email/events`, the first
  address, still takes both (told apart by PostShiba's signature header), for endpoints made before. The app checks each
  request's signature and refuses one signed more than 5 minutes ago. Of its events it reads `processed` (sent),
  `delivered`, `bounce` (a hard one, `type` `bounce`, or a refusal), `spamreport` (a complaint), `dropped` for its
  suppression list, and any `dropped` of a changelog email (below); deferrals, unsubscribes and other drops aren't Tuti's.
- **Receiving**, with `PROJECT_EMAIL_RECEIVER=postshiba`: a domain-bound inbox on the server's own host, its address
  `*` (a catch-all), its webhook `<APP_URL>/api/inbound/email/postshiba` in the JSON format (PostShiba JSON, the
  default), and the inbox's signing secret (`webhook_secret`) as `POSTSHIBA_INBOUND_SECRET`. The host's MX then points
  at PostShiba's inbound host (it refuses a host that already has an MX, so the record moves first). Its JSON carries
  no raw message, so the app fetches each one by its id (`GET /inboxes/<inbox>/inbound_messages/<id>`) before it
  answers, which needs `POSTSHIBA_API_KEY` to be a team admin's (another's gets no raw message). It takes PostShiba's
  own SPF, DKIM and DMARC results; an address nobody has is answered 200, since PostShiba took the mail already.
- **Changelog emails** go through its bulk send (`POST /emails/bulk`): one call for up to 1,000 subscribers, each
  call sized to the room the limits below leave. It takes no idempotency key, so each call carries a `reference`,
  and a call whose answer is lost (a timeout, say) is looked up by it (`GET /emails/bulk`) about ten minutes on,
  before anything is sent again (a call a run never made, dying first, is sent again without asking; the lookups'
  requests count against the 300 a minute); one PostShiba can't say anything about is kept as sent a day after the
  call (when PostShiba expires what a bulk send still holds), logged. A copy PostShiba drops (a suppressed or bounced address,
  an expired send) comes back as a `dropped` event naming its entry and subscriber: it's left out of the editor's
  sent count, and the project gets the email back. A call refused for the key, the tenant or its domain sends
  nothing and stalls the entry, retried as a failed send is, until it's fixed.
- **Limits**: its cluster's emails in the clock's hour and in any 24 hours, a boost included, read from
  `GET /clusters/{id}` every few minutes, and its API's 300 sends a minute a key. `email.postshiba` in the config
  file sets them lower. A send PostShiba refuses as over its limits (a 429) waits as long as its `Retry-After` says
  and is sent again: a job's or a request's emails for up to ten seconds in all (a second at least each time), a
  changelog's bulk call while its run has the time. A longer wait fails the send for its job's next try, and leaves a changelog due.
- **Attachments**: PostShiba's API takes files of its own list of kinds only (pictures, PDF, Office and
  OpenDocument files, text, CSV, zip, calendar invites, contact cards), 10 at most and 18 MB together: a reply with
  any other refuses to send, and says so.

The cost, taken knowingly: PostShiba lets a tenant stop suppressing hard bounces, but a spam report or a one-click
unsubscribe always puts the address on that tenant's list, and no send can skip it. Its tenants keep PostShiba's
default (hard bounces suppress too, which Tuti keeps itself anyway), and a complaint about one project's mail on
`tuti-projects` stops every project's mail from the default address to that address: Tuti sees each such send as
dropped (the address on the provider's list), and only the operator lifts it, at PostShiba. A project's own tenant
keeps its complaints to itself.

**Adopting tenants made by hand** (tuti.so's were, 2026-12-12): name the shared tenant `tuti-projects` with the host
on it, and each project's `project-<project id>` with its domains on it, then list `postshiba`. The server makes
nothing PostShiba has: it makes one login of its own for each tenant as it first sends under it (logins made by hand
stay, and their passwords aren't read). A host PostShiba has on another tenant is refused, naming it: move it to
`tuti-projects` (PostShiba's domain page, Move). A team's domain is found by its name; its `email_domain` row needs
the token its records lead to, set by hand.

#### Sending from the team's own domain

On a Pro plan, with Amazon SES as the provider, a team can have replies come from its own address
(`support@acme.com`) instead of the project's support address: Settings → Inbox › Email takes the
address and shows two CNAMEs, which point into the server's own mail host rather than at SES, so they
outlive a change of provider or account:

- `tuti._domainkey.<their domain>` → `<token>.dkim.<SUPPORT_EMAIL_DOMAIN>`, its DKIM record;
- `rp.<their domain>` → `<token>.rp.<SUPPORT_EMAIL_DOMAIN>`, its return path.

The token is the domain's own, made when it's added. Tuti looks the records up itself ("Check", and a
daily check): only once `tuti._domainkey` leads to the domain's own token, and the TXT there holds the
server's key, does it add the domain to SES (tagged with the project), signing with the server's key
under the selector `tuti`, with `rp.<their domain>` as its MAIL FROM (SES uses its own while that
isn't found). Every domain's record leads to the same key, so SES's check alone would pass a record
another project's removed domain left behind. Once SES finds the key, replies come from that address
under the project's own tenant, with the domain associated with it; Reply-To stays the conversation's own
address, so replies still come back. If SES stops finding it, replies come from the project's support
address again, with the reason on Settings → Inbox › Email. A domain is one project's alone; one SES
already has for anything else, or under a domain that sends for anyone else, is refused. Removing it
has SES forget it.

The daily check looks the records up on every such domain, SES's or not. Any clear answer without
`tuti._domainkey` leading to the domain's own token is a miss: a domain SES has stops sending, and one
still missed 7 days after its first miss is let go, so a new owner can add it. A lookup that passes
again gives it back. Without `rp.<their domain>` at its token, a domain still sends (on DKIM alone),
but Settings shows its return path as missing and the server logs it.

Some DNS hosts answer with what a CNAME leads to rather than the CNAME (Cloudflare's "flatten all
CNAMEs"), which hides the token: the team is told to turn flattening off for `tuti._domainkey`. That
is a miss too, but a domain that was sending when first missed that way keeps sending while the TXT
it answers with holds the server's key, and the project's owners and admins are emailed twice: when
it's first missed, and a day before it's let go.

A domain added before these records keeps SES's own (Easy DKIM's 3 CNAMEs), shown and checked as
before, until it's removed and added again.

A project can add more domains through the API (`support.setEmailDomain` with an address on another
domain; `support.checkEmailDomain` and `support.removeEmailDomain` take a `domain`). Each is checked,
given to SES and let go on its own, as above, but replies come from the first alone until senders per
kind of mail come. A project has 10 at most. The first stays in `email_domain`, the others in
`project_email_domain` (their keys at each provider in `project_email_domain_key`); removing the first
moves the oldest other one into its place, its records and their state with it.

**The server's DKIM key and its two wildcard records.** Before teams can add domains, the server
needs a key of its own and two records on `SUPPORT_EMAIL_DOMAIN`; without the key, adding a domain is
refused (saying so) and domains added before keep sending. Make an RSA key of 2048 bits
(`openssl genrsa 2048`) and set it as `PROJECT_EMAIL_DKIM_KEY` on the web app and the worker: the PEM,
its line breaks written `\n` if need be, or its base64 alone. A key that is set and can't be read stops
the server starting. First, give any project whose mail name is `dkim` or `rp` a new one (see Mail
names, above; `SELECT * FROM mail_subdomain WHERE subdomain IN ('dkim', 'rp') AND "projectId" IS NOT NULL`
finds them): the records below hide the wildcard MX from `dkim.<SUPPORT_EMAIL_DOMAIN>` and
`rp.<SUPPORT_EMAIL_DOMAIN>`, so mail to such a project's `support@` address would stop arriving. Then
publish, at your DNS provider:

- `*.dkim.<SUPPORT_EMAIL_DOMAIN>` TXT `v=DKIM1; k=rsa; p=<the public key's base64>` (from
  `openssl rsa -in key.pem -pubout`, without its first and last lines), which every team's
  `tuti._domainkey` record leads to. Until it holds the key, teams' domains aren't added to SES and
  show that the server's records aren't set up (nothing for them to change), and the server logs it;
- `*.rp.<SUPPORT_EMAIL_DOMAIN>` MX `10 feedback-smtp.<SES region>.amazonses.com` and TXT
  `v=spf1 include:amazonses.com ~all`, which every team's return path leads to.

Give the API user `ses:PutEmailIdentityMailFromAttributes` (redeploy `infra/ses-sending`) before
updating; until then a domain sends from SES's own MAIL FROM, and the server logs each try.

**Giving SES the key, and changing it.** Each domain's key at SES is a step Tuti writes down before it
calls SES: it gives the key until SES takes it (each minute for an hour, then daily), never giving a
key SES already took (SES checks a domain again whenever it gets one), then reads SES's state each
minute for an hour after, and daily from then, until SES has the domain verified. While a step stands
nothing is sent from the domain (replies, sign-in links and the project's other emails come from its
support address, changelog emails wait till it's done, since only the team's own domain sends them, and a test email is refused), and Settings
still shows it verified. Still unverified at
the hour, it shows that the server's records aren't set up (or what the team's record lacks), and the
server logs it. A team's own Check calls SES for it only once an hour, past the step's hour.

The calls these steps make, and teams' checks past them, are kept under `email.domainCallsPerHour` in
the config file (1,000 by default, a tenth for teams' checks): what doesn't fit waits for the next hour,
and those minutes don't count toward a step's hour.

To change the key, follow **Changing the server's DKIM key** under "Changing the provider" (below).

Give the API user `ses:PutEmailIdentityDkimSigningAttributes` (redeploy `infra/ses-sending`) before
changing a key; until then SES refuses the new key, and the domains stop sending at the step's hour.

Teams' domains can be anything, so the API user `infra/ses-sending` makes may act
on any identity in their region: deploy it in a region whose SES has only Tuti's identities (SES
keeps identities, quotas and production access per region), with the support domain and the domain
Tuti's own mail comes from verified there.

#### Changing the provider

These steps move a server's projects' email from one provider to another, with both listed, and back. They're
written for Amazon SES to PostShiba; going back swaps the two, with the differences given below. Tuti's cloud
(tuti.so) follows them to list both, send and receive with PostShiba, and keep Amazon SES ready. Teams change
nothing: their records lead into the server's own host, never to a provider, and so do the one-click DNS setup's.
Tuti's own mail (`SMTP_*`, `EMAIL_FROM`) isn't touched.

Where a step says to run the daily check by hand: in Hatchet's dashboard, run the task `check-email-domains` with
the input `{}` (it runs by itself at 05:23 UTC). A server with jobs inline has no daily check: there a domain is
looked at only when its team presses Check in Settings → Inbox › Email.

**Before you start.** Check each of these first:

1. Every web app and worker runs the same release, and it knows both providers. A release that doesn't know a
   provider won't start with it listed.
2. You're outside the hold under "Sending limits" (above): no change of sender or of account from 24 hours before
   the release that counts SES's sends by account until 24 hours after the release before it stopped running.
3. The server's DKIM key and its two wildcard records are in place, and `check-email-domains` has run since then
   ("The server's DKIM key and its two wildcard records", above).
4. The host receives and sends at the current provider, and `PROJECT_EMAIL_ON_HOST=true` is set ("Sending from
   `<name>@<domain>`", above). PostShiba verifies exact hosts only. The server won't start with it listed and that
   setting off, and once PostShiba sends, a project still on the old address form has its email refused. So first
   give each such project a new mail name. The log names them each time the server starts ("These projects' mail
   names keep their old addresses"), and so does this query:

   ```sql
   SELECT subdomain, "projectId" FROM mail_subdomain WHERE "projectId" IS NOT NULL AND (length(subdomain) > 31
     OR subdomain IN ('abuse', 'admin', 'administrator', 'dkim', 'hostmaster', 'info', 'mailer-daemon', 'no-reply',
       'noc', 'noreply', 'postmaster', 'rp', 'sales', 'security', 'support', 'webmaster'));
   ```

   Rename each one as "Mail names" says (above). Its old addresses stop working, so tell its team the new one to
   forward their support address to. Wait until no release from before mail names were cut to 31 characters runs
   anywhere: that release can still give a project a name the new form can't take.
5. Teams' domains still on SES's own records were added before the two CNAMEs, so their `token` is empty. They work
   at SES alone. After the change they send from the project's default address, and their changelog emails wait.
   Find them:

   ```sql
   SELECT "projectId", domain FROM email_domain WHERE token IS NULL
   UNION ALL SELECT "projectId", domain FROM project_email_domain WHERE token IS NULL;
   ```

   Ask each team to remove the domain and add it again (Settings → Inbox › Email), then to publish the two records
   it shows. Until those verify, the domain sends from the default address.

**List the new provider and keep it ready.**

6. At PostShiba, get an API key (Full access, and a team admin's if PostShiba will receive too) and the team and
   cluster ids. Add a webhook endpoint for its events at `<APP_URL>/api/email/events/postshiba` (scope Team) and keep
   its signing secret ("PostShiba", above).
7. On the web app and the worker, set `PROJECT_EMAIL_PROVIDERS=ses,postshiba` and `PROJECT_EMAIL_SENDER=ses` (with
   two listed, the sender must be named). In the same change, set `POSTSHIBA_API_KEY`, `POSTSHIBA_TEAM_ID`,
   `POSTSHIBA_CLUSTER_ID` and `POSTSHIBA_WEBHOOK_SECRET`: the server won't start with them set and PostShiba not
   listed. Deploy. SES still sends, and nothing changes for projects.
8. Add the host's records for PostShiba: `tuti._domainkey.<host>` CNAME `host.dkim.<host>`, and `rp.<host>` CNAME
   PostShiba's return path host (`rp.postshiba.com`, as its page for the host shows).
9. Run the daily check by hand. It makes the shared tenant `tuti-projects` with its login, and adds and checks the
   host. It then gives PostShiba every team's domain whose record Tuti finds at its own token. Each domain goes into
   its project's own tenant, signed with the server's key, and PostShiba is asked for its check. PostShiba takes 50 of
   these calls an hour from Tuti, two or three per domain, so one run reaches about 15 to 20 domains. With more, run it
   again each hour, or let the daily check finish over the following days. It's done when a run's log has neither
   "Keeping postshiba ready with the server's own mail host failed" nor "An email provider kept ready hasn't verified
   a team's domain the sender has", and this query returns nothing:

   ```sql
   SELECT domain FROM email_domain WHERE token IS NOT NULL AND domain NOT IN
     (SELECT domain FROM email_domain_key WHERE provider = 'postshiba' AND taken IS NOT NULL)
   UNION ALL SELECT domain FROM project_email_domain WHERE token IS NOT NULL AND domain NOT IN
     (SELECT domain FROM project_email_domain_key WHERE provider = 'postshiba' AND taken IS NOT NULL);
   ```

   A domain whose record Tuti doesn't find yet stays on that list until its team fixes the record, as it does at SES.

**Change the sender.**

10. Check that the server's DKIM key hasn't changed in the last day (below). Then set `PROJECT_EMAIL_SENDER=postshiba`
    on the web app and the worker, and deploy. While the deploy runs, each container sends with its own setting, and
    both providers have every domain verified, so either works. From then on:
    - Replies, sign-in links and the other emails go through PostShiba, under `tuti-projects` or the project's own
      tenant.
    - Changelog emails go through PostShiba's bulk send, paced by its cluster's limits ("Sending limits", above).
      PostShiba gives no count of its own, so size `email.postshiba`'s `otherMailShare` for everything that isn't a
      changelog email.
    - SES's late bounces and complaints still count, at `/api/email/events` and `/api/email/events/ses`. Keep `ses`
      listed for at least as long as they can come in.

    To confirm it worked, send a reply from a project on the default address and one from a team's own domain. Each
    should arrive with DKIM `pass` for the From's domain.
11. A day later, once SES's last mail has had time to bounce back to it, move the return path's wildcard records to
    PostShiba. Remove `*.rp.<host>`'s MX and TXT, then add `*.rp.<host>` CNAME `rp.postshiba.com`. The MX and TXT go
    first because a CNAME can't sit beside other records. Until then, PostShiba sends with its return path marked
    failed, and DMARC passes on DKIM. A bounce that comes back after the receiver accepted the mail reaches SES and is
    lost: most hard bounces are refusals at sending, which PostShiba sees itself. After the change, SES (kept ready)
    fails its MAIL FROM check on teams' domains, since their return path now leads to PostShiba. The daily check sets
    it again each day, and it passes once the records lead back to SES.

**Receive with PostShiba** (optional, and separate from sending). Lower the TTL of the host's own MX a day ahead.
Then do the three steps back to back: mail PostShiba takes before the last one is deployed gets a 404 from the app.

12. Point the host's own MX (`<host>`, not the wildcard) at PostShiba's inbound host. PostShiba won't take a host that
    has another MX, so the record moves first.
13. At PostShiba, make a domain-bound inbox on the host: address `*`, webhook `<APP_URL>/api/inbound/email/postshiba`,
    JSON format.
14. Set `PROJECT_EMAIL_RECEIVER=postshiba` and `POSTSHIBA_INBOUND_SECRET` (the inbox's `webhook_secret`) on the web app
    and the worker, with `POSTSHIBA_API_KEY` a team admin's, and deploy.

Mail that still reaches SES through a cached MX comes in by the signed POST, which stays open. Leave the wildcard MX
(`*.<host>`) with the receiver behind it (SES's receipt rule and Lambda, or the worker's own) for as long as the old
addresses (`support@<name>.<host>`) should keep arriving. Removing it ends them for every project.

**Going back** (PostShiba to SES) follows the same steps with the two providers swapped. The differences:

- SES must have the host verified first: that's yours to do, and the daily check logs "Amazon SES, kept ready, hasn't
  verified" until it does. SES's API user needs the permissions `infra/ses-sending/deploy.sh` gives it (above).
- Step 11 puts back `*.rp.<host>` MX `10 feedback-smtp.<region>.amazonses.com` and TXT
  `v=spf1 include:amazonses.com ~all`, with the CNAME removed first. Then run the daily check by hand. Where SES gave
  up on a domain's MAIL FROM while the records led to PostShiba, the check sets it again, and SES looks once more.
  Until then SES sends with its own MAIL FROM, and DMARC passes on DKIM.
- Nothing is carried over from PostShiba's suppression lists. Complaints are already in each project's `email_block`.
  An address PostShiba stopped on `tuti-projects` because of another project's complaint gets the other projects'
  mail again.
- To receive with SES again, point the host's MX back at `inbound-smtp.<region>.amazonaws.com` (the receipt rule
  already has the `<host>` recipient). A day later, once PostShiba's last deliveries are through, unset
  `PROJECT_EMAIL_RECEIVER` and `POSTSHIBA_INBOUND_SECRET` in the same change (the server refuses the secret without
  `postshiba`), and delete the inbox at PostShiba. Unset rather than `ses`: they mean the same, and a release before
  `ses` was accepted won't start with it, so a rollback or a container of that release restarting stays up.

To drop a provider from `PROJECT_EMAIL_PROVIDERS` altogether, wait until its late events no longer matter (a few days
after it last sent): once it's unlisted, its event addresses answer 404. Take its settings out in the same change.
Its tenants and domains stay at the provider until you delete them there.

**Tenants and suppression lists.** Neither moves by hand. Each provider makes its own tenants as the daily check keeps
it ready, or before its first email: on SES `<configuration set>_shared` and `<configuration set>_<project id>`, on
PostShiba `tuti-projects` and `project-<project id>`. Tuti keeps hard bounces and complaints per project itself
(`email_block`), whichever provider sends, so the new provider doesn't email an address the old one had learned to
drop. Tenants left from before tenants by domain are covered by "Updating a server from a tenant per project" (above).

**Changing the server's DKIM key.** One record name serves every key. Mail signed with the old key can meet the new
record for one TTL on either side of the change, and fail DKIM. DMARC then passes only on the return path, which
doesn't hold for a domain without its `rp` record, for one whose DMARC asks for strict SPF alignment (`aspf=s`), or
for any domain within a day of a change of sender (its return path still leads to the old sender). Such mail can be
refused in that window. So never change the key within a day of a change of sender, or the sender within a day of
a key change.

1. Check that this release has run `check-email-domains` once: that run writes down which key each provider holds.
2. A day ahead, lower the TTL of the `*.dkim.<host>` TXT to a few minutes.
3. Make the new key (`openssl genrsa 2048`), set it as `PROJECT_EMAIL_DKIM_KEY` on the web app and the worker, and
   deploy. Then replace the `*.dkim.<host>` TXT with its public half. Tuti gives a domain the new key only once it
   finds the TXT holding it, and the server logs that it's waiting until then; the providers keep the old key, which
   the old TXT still holds. Done the other way round, mail signed with the old key meets the new record until the
   deploy.
4. Once your DNS provider's servers answer the new TXT, run the daily check by hand. For each domain whose sender
   holds the old key, it opens a step: the key is given, the provider is asked for its check, and `work-email-key-steps`
   reads it each minute until it's verified. While a domain's step stands nothing is sent from it: its mail goes from
   the default address, and its changelog emails wait. Each domain takes two of the sender's hourly calls, a tenth of
   which are kept for teams' own checks. On PostShiba (50 an hour) that's about 20 domains an hour, so 100 domains take
   about five hours, the calls coming back on the clock's hour. On SES (`email.domainCallsPerHour`, 1,000 by default)
   it's a few hundred an hour. `work-email-key-steps` gives the rest as each hour's calls come back; held minutes
   don't count towards a step's hour.
5. A provider kept ready gets the new key from the daily check alone, within its own hourly calls. With many
   domains, run the check by hand again each hour until it has them all, and don't change the sender until then.
6. On PostShiba, the server's own host signs with the key too: `tuti._domainkey.<host>` leads to the same `*.dkim`
   TXT. Tuti doesn't give it the new key, whether PostShiba sends or is kept ready. Give it by hand as soon as the new
   TXT is out: on PostShiba's page for the host (DKIM, import the new key as PEM, selector `tuti`), or with
   `PATCH /sending_domains/<host's id>`, then its Verify. Until then, projects' mail from the default address fails
   DKIM against the new record.
7. The change is done when this query returns nothing (the fingerprint is
   `printf %s '<the new TXT's p= value>' | sha256sum | cut -c1-32`):

   ```sql
   SELECT provider, domain FROM email_domain_key WHERE provider IN ('ses', 'postshiba')
     AND ("openedAt" IS NOT NULL OR taken IS DISTINCT FROM '<fingerprint>')
   UNION ALL SELECT provider, domain FROM project_email_domain_key WHERE provider IN ('ses', 'postshiba')
     AND ("openedAt" IS NOT NULL OR taken IS DISTINCT FROM '<fingerprint>');
   ```

   List the providers in `PROJECT_EMAIL_PROVIDERS`: one no longer listed keeps its rows and never takes the key. A
   domain whose record Tuti doesn't find stays on the list too, until its team fixes the record; once only those are
   left, the change is done. Then raise the TXT's TTL again.

**A team's domain moving between Tuti servers** (from Tuti's cloud to a self-hosted server, say). The names in a
team's zone (`tuti._domainkey`, `rp`) are the same on every Tuti server, so a domain is on one server at a time:

1. The team removes the domain on the server it's leaving (Settings → Inbox › Email). That server's providers forget
   it, and its mail goes from that project's default address.
2. They add it on the other server, which shows two records leading to its own host under a new token, and replace
   their two CNAMEs with those.
3. The other server finds them, gives its sender the domain, and sends from it once verified (Check shows when).

Between steps 1 and 3 neither server sends from the domain. Removing it first matters. A server whose record moved
away stops sending from the domain only at its next check, and until then it signs with a key the record no longer
leads to. And where both servers use one provider account, the second can't add a domain the first still holds there.

#### The project's other emails

With email on, what a project sends its users (portal sign-in links and password resets, "<name> gave
you access", "it shipped") comes from the project too: `"<Project>" <updates@<subdomain>.<domain>>`,
or `updates@` the team's own domain once it's verified (under the project's own tenant), with Reply-To
its support address while the inbox is on, so answers land in the Inbox. "It shipped" waits while
the project's email is paused, like replies do; sign-in links never wait. Tuti's own
mail to teams (sign-up, invites, credits) stays on `EMAIL_FROM`, and without `SUPPORT_EMAIL_DOMAIN`
everything does.

#### Bounces and complaints

SES's events (sends, deliveries, bounces, complaints) go through SNS to `/api/email/events` (or its own address,
`/api/email/events/ses`, which takes the same), subscribed
by `infra/ses-sending/deploy.sh` run again with `APP_URL` once the app lists `ses` with its settings (it confirms the subscription). The app
checks SNS's signature and takes only `SES_EVENTS_TOPIC_ARN`'s messages, each once, and reads each as one Tuti event
(sent, delivered, bounced, complained, or dropped as the address is on SES's suppression list), the same whichever
provider sends. A reply's email is found by its Message-ID, Tuti's or SES's, and shows as delivered, bounced (with the
receiving server's reason) or marked as spam; its state only moves forward, so a late delivery never hides a bounce.

An address that marks any of a project's emails as spam, or bounces for good, goes on the project's own block list
(`email_block`, saying which: a bounce's row never turns back into a complaint's), and gets no more email from the
project, whichever provider sends; replies still reach them in the widget. One way past it: an address that
complained still gets a sign-in, password reset or confirm-your-address link it asks for, 3 a day at most per address
and per visitor, so a complaint never shuts them out of a portal; a bounce holds those links too. A changelog
confirmation link is no such link: the changelog never goes to a blocked address, so subscribing, or the subscription
page's "Email me a link", sends it none (the usual answer). A send SES dropped
because the address is on its suppression list isn't a new bounce: it isn't counted and adds no row, and a reply shows
that SES won't send to the address. Lifting either is the operator's, by hand: the address's row in `email_block`,
and its suppression at SES.

On a server selling plans, every email a project sends (replies, "shipped", sign-in links, …) is
tagged with the project (an SES message tag), and its events add up per project and day: sent,
bounced for good, and complaints, kept a month. Updating the stack from before send events
(`infra/ses-sending/deploy.sh` again) adds them. Projects email their users from the start, and those
counts keep it safe for everyone's delivery (`packages/jobs/src/email-limits.ts`):

- In its first week, a project sends up to 200 emails a day (replies and "it shipped"); the rest wait
  for tomorrow.
- Over the last two weeks, more than 1.5% of its emails bouncing (once it has sent 100), or 3
  complaints above 0.03% of its emails (5 at any rate), pauses its email: replies and "it shipped"
  wait, sign-in links still go. Its owners and admins are emailed why, and the operator
  (the config file's `ownPortal.owner`) gets a link that resumes that pause (it lasts as long as the pause); its rates count afresh from then.
  Resuming sends the held replies, but not the changelog, "it shipped" and reply-to-voters emails the pause held: those
  go to many people at once, the kind of list that paused it.

Self-hosted servers (no plans sold) have neither, and without `ownPortal.owner` nothing is paused
(nobody could resume it).
