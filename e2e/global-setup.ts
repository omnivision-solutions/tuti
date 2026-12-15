import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

import { startCannyFake, startCloudflareFake, startDnsFake, startFeaturebaseFake, startFerndeskFake, startFrillFake, startGithubFake, startGoogleFake, startHelpCenterFake, startIntercomFake, startModelFake, startNoltFake, startOpenAIFake, startS3Fake, startSiteFake, startStripeFake, startUserjotFake, startAppsumoFake, startBrowserUseFake, startSlackFake } from "@tuti/testkit";
import { startMigratedPostgres } from "@tuti/testkit/postgres";
import { startSesFake } from "@tuti/testkit/ses";
import { startSmtpFake } from "@tuti/testkit/smtp";

import { SCREENSHOTS_DIR } from "./checkpoint";
import { APP_URL, CLOUD_URL, cloudEnv, serverEnv, SUPPORT_EMAIL_DOMAIN, TRIAL_URL, trialEnv } from "./env";
import { MAIL_DIR } from "./mail";

/**
 * A throwaway Postgres, a local SMTP server (emails land in e2e-mail/), the
 * model fake (the AI provider: AI drafting, decisions, and embeddings for duplicate detection from the OpenAI fake behind it), the S3 fake (image uploads), the
 * DNS fake (custom domains' TXT records), the Cloudflare fake (their certificates), the Featurebase, Canny, Frill, Nolt and UserJot fakes (imports) and the
 * production build of the web app (`pnpm build` first; `pnpm test:e2e` does),
 * with background jobs running inline: twice, as a self-hosted server (APP_URL) and as Tuti's cloud,
 * which sells plans (CLOUD_URL), and as the cloud with a free trial (TRIAL_URL), all on the same database.
 */
export default async function globalSetup() {
  // A server already on the port (another checkout's run) would answer for ours, which then
  // fails to start: the journeys would quietly test that other code. (Checked again below: the
  // run waits for its own server to say it's listening.)
  for (const url of [APP_URL, CLOUD_URL, TRIAL_URL]) {
    if (await portTaken(new URL(url))) {
      throw new Error(`Something is already serving ${url} (another test run?). Stop it, or set E2E_PORT to a free port.`);
    }
  }
  rmSync(SCREENSHOTS_DIR, { recursive: true, force: true });
  rmSync(MAIL_DIR, { recursive: true, force: true });
  mkdirSync(MAIL_DIR);
  let sent = 0;
  const smtp = await startSmtpFake({
    // Written under a temporary name, then renamed: readers only ever see whole files.
    onEmail: (email) => {
      const name = join(MAIL_DIR, `${String(++sent).padStart(5, "0")}.json`);
      writeFileSync(`${name}.tmp`, JSON.stringify(email));
      renameSync(`${name}.tmp`, name);
    },
  });
  const openai = await startOpenAIFake();
  // Journeys run in other processes; they set vectors through the fake's /fixtures (e2e/openai.ts).
  process.env.E2E_OPENAI_URL = openai.url;
  const model = await startModelFake({ embeddings: openai });
  // Journeys script its replies through /_fake/replies (e2e/model.ts).
  process.env.E2E_MODEL_URL = model.url;
  // Autopilot's check (E5) accepts every article edit a journey doesn't script its review for, its claim confirmed.
  model.otherwise(
    JSON.stringify({
      claims: [{ claim: "What the edit says", check: "confirmed", evidence: "src/app.ts:1" }],
      accuracy: 5,
      needed: 5,
      placement: 5,
      voice: 5,
      proportion: 5,
      verdict: "accept",
      reasons: [],
    }),
    '"article_after"',
  );
  // Every project's first board, "Feature requests", is translated into a language kept up to date (docs/plan.md L14): its
  // name in any labels request a journey doesn't script, or sent again alone where a journey's reply covers only its own
  // labels (matched by its place in the request, `<i>.n`; a journey's own scripted reply comes first).
  for (let i = 0; i < 10; i++) {
    model.otherwise(JSON.stringify({ segments: { [`${i}.n`]: "Funktionswünsche" } }), `"${i}.n":"Feature requests"`);
  }
  // Duplicates: the decision model calls every candidate the embeddings find a duplicate, so the embeddings' fixtures decide.
  model.otherwiseDecide({ "*": { duplicate: 0.9, related: 0.05, different: 0.05 } }, '"existing_0"');
  // The spam filter's AI check (only for a project with guidance): every new conversation no free check decided is
  // clearly not spam, so it's released at once, unless a journey scripts another answer. Matched by what only its state holds.
  model.otherwiseDecide({ spam: 0.1 }, '"examples":{"spam":');
  // Translate conversations is on by default: asked first, every customer message a journey doesn't script is in the team's
  // language already, so nothing is translated (e2e/inbox-translation.spec.ts scripts its German ones).
  model.otherwiseDecide({ needs_translation: 0.05, own_words: 0.95 }, '"team_language"');
  // Whether the docs found answer a question (answeringSections): yes, unless a journey scripts otherwise.
  model.otherwiseDecide({ answerable: 0.9 }, '"sections":[');
  const s3 = await startS3Fake();
  const github = await startGithubFake();
  // Journeys set up their own installs through the fake's /_fake/next-install (e2e/github.ts).
  process.env.E2E_GITHUB_URL = github.url;
  // Continue with Google: journeys say who signs in next through /_fake/next-sign-in (e2e/social.ts); GitHub's is on its fake.
  const google = await startGoogleFake();
  process.env.E2E_GOOGLE_URL = google.url;
  const dns = await startDnsFake();
  // Journeys publish TXT records through the fake's /_fake/txt (e2e/dns.ts).
  process.env.E2E_DNS_URL = new URL(dns.url).origin;
  const cloudflare = await startCloudflareFake();
  // Journeys say when Cloudflare has a domain's certificate through /_fake/certificate (e2e/dns.ts).
  process.env.E2E_CLOUDFLARE_URL = cloudflare.env.CLOUDFLARE_API_URL;
  const site = await startSiteFake();
  // A team's own website; journeys make it forward a path to their portal through /_fake/forward (e2e/site.ts).
  process.env.E2E_SITE_URL = site.origin;
  // Stripe for buying credits and plans: its pages post the events Stripe would to the cloud's webhook.
  const stripe = await startStripeFake({ webhookUrl: `${CLOUD_URL}/api/stripe/webhook` });
  // AppSumo's sign-in, for redeeming its licenses; journeys get a buyer's code through /_fake/code.
  const appsumo = await startAppsumoFake();
  process.env.E2E_APPSUMO_URL = appsumo.url;
  // Amazon SES for projects' email and teams' own domains, delivering what it sends to the journeys' mail server; journeys
  // say when SES finds a domain's records through /_fake/verify (e2e/ses.ts).
  const ses = await startSesFake({ smtp });
  process.env.E2E_SES_URL = ses.url;
  // The server's own DKIM record, which every team's tuti._domainkey CNAME leads to (docs/support-email.md).
  dns.txt(`*.dkim.${SUPPORT_EMAIL_DOMAIN}`, [ses.dkimRecord]);
  // Featurebase's API, for imports: made-up contacts and admins, its key FAKE_FEATUREBASE_KEY.
  const featurebase = await startFeaturebaseFake();
  // Journeys run in other processes; they let the slow key's pages answer through the fake's /_fake/release.
  process.env.E2E_FEATUREBASE_URL = featurebase.url;
  // Intercom's API, for imports: made-up contacts and a help center, its token FAKE_INTERCOM_TOKEN.
  const intercom = await startIntercomFake();
  // Ferndesk's API, for imports: a made-up help center, users and AI conversations, its key FAKE_FERNDESK_KEY.
  const ferndesk = await startFerndeskFake();
  // Canny's API, for imports: made-up users, feedback and changelog, its key FAKE_CANNY_KEY.
  const canny = await startCannyFake();
  // A team's public help center, for imports by address (served on this machine: the servers allow private addresses).
  const helpCenter = await startHelpCenterFake();
  process.env.E2E_HELP_CENTER_URL = helpCenter.url;
  // Frill's API, for imports: made-up followers, ideas and announcements, its key FAKE_FRILL_KEY.
  const frill = await startFrillFake();
  // Nolt's API, for imports: made-up users and feedback, its key FAKE_NOLT_KEY.
  const nolt = await startNoltFake();
  // UserJot's API, for imports: made-up members and companies, its key FAKE_USERJOT_KEY.
  const userjot = await startUserjotFake();
  // Browser Use's cloud browser, for Screenshots; journeys steer its runs by what they ask for (FAKE_UNREACHABLE, FAKE_SLOW, FAKE_CANT_SIGN_IN), never by scripting the next run, which a journey beside them could take.
  const browserUse = await startBrowserUseFake();
  process.env.E2E_BROWSER_USE_URL = browserUse.url;
  // Slack's authorize page and Web API, for Add to Slack; journeys say who installs it next through /_fake/next-install (e2e/slack.spec.ts).
  const slack = await startSlackFake();
  process.env.E2E_SLACK_URL = slack.env.SLACK_URL;
  const postgres = await startMigratedPostgres("tuti_e2e");
  // Journeys spend a project's credits, and grant them with the operator's script (e2e/credits.ts).
  process.env.E2E_DATABASE_URL = postgres.url;
  const env = {
    ...process.env,
    ...serverEnv,
    DATABASE_URL: postgres.url,
    SMTP_HOST: smtp.host,
    SMTP_PORT: String(smtp.port),
    ...model.env,
    ...s3.env,
    ...github.env,
    // Continue with GitHub, with the App's client (as on tuti.so).
    GITHUB_CLIENT_ID: github.env.GITHUB_APP_CLIENT_ID,
    GITHUB_CLIENT_SECRET: github.env.GITHUB_APP_CLIENT_SECRET,
    ...google.env,
    ...stripe.env,
    ...appsumo.env,
    DNS_LOOKUP_URL: dns.url,
    ...cloudflare.env,
    ...ses.env,
    ...featurebase.env,
    ...intercom.env,
    ...ferndesk.env,
    ...canny.env,
    ...frill.env,
    ...nolt.env,
    ...userjot.env,
    ...browserUse.env,
    ...slack.env,
    NODE_ENV: "production",
    // start.sh would otherwise take its settings from Infisical: the journeys' servers use only these.
    INFISICAL_TOKEN: "",
  };
  const started = await Promise.allSettled([startServer(APP_URL, env), startServer(CLOUD_URL, { ...env, ...cloudEnv }), startServer(TRIAL_URL, { ...env, ...trialEnv })]);
  const servers = started.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  const failed = started.find((result) => result.status === "rejected");
  if (failed) {
    servers.forEach((server) => server.kill());
    throw failed.reason;
  }

  return async () => {
    servers.forEach((server) => server.kill());
    await Promise.all([postgres.stop(), smtp.close(), openai.close(), model.close(), s3.close(), github.close(), google.close(), dns.close(), cloudflare.close(), site.close(), stripe.close(), appsumo.close(), ses.close(), featurebase.close(), intercom.close(), ferndesk.close(), canny.close(), helpCenter.close(), frill.close(), nolt.close(), userjot.close(), browserUse.close(), slack.close()]);
    // Every scripted reply was used, and nothing asked the model unscripted.
    model.done();
  };
}

/** Starts the production build at `url` with `env` the way the image does (start.sh: its migrations, then the server and its settings), once it's listening. */
async function startServer(url: string, env: NodeJS.ProcessEnv) {
  const server = spawn("apps/web/start.sh", [], { env, stdio: ["ignore", "pipe", "inherit"] });
  // Next.js logs "Ready in" once *this* server listens; a server that couldn't take the port exits
  // instead, so another run's server answering on it can't pass for ours.
  let output = "";
  server.stdout.on("data", (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-4096);
  });

  const deadline = Date.now() + 30_000;
  while (!output.includes("Ready in") || !(await fetch(url).then((r) => r.ok, () => false))) {
    if (server.exitCode !== null || Date.now() > deadline) {
      server.kill();
      throw new Error(`The web app didn't start on ${url} (did you run pnpm build? is the port free?)`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  // start.sh's keep-alive, which every response announces: idle connections outlast proxies' pools (Traefik's 90 s)
  // and Playwright's, so a request is never sent on a connection the server is closing (a reset).
  const keepAlive = await fetch(url).then(
    (r) => r.headers.get("keep-alive"),
    (error: unknown) => `none: ${error}`,
  );
  if (keepAlive !== "timeout=120") {
    server.kill();
    throw new Error(`The web app on ${url} keeps idle connections "${keepAlive}", not start.sh's "timeout=120"`);
  }
  return server;
}

/** Whether something accepts connections on the URL's port (a timeout counts as taken). */
function portTaken({ hostname, port }: URL) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: hostname, port: Number(port) });
    const done = (taken: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(taken);
    };
    const timer = setTimeout(() => done(true), 1_000);
    socket.once("connect", () => done(true));
    socket.once("error", (error: NodeJS.ErrnoException) => done(error.code !== "ECONNREFUSED"));
  });
}
