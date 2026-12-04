import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Who installs the app next and where: the workspace (`team`), or for an organisation-wide install (`team` null) the
 * organisation (`enterprise`), and the Slack user who installs it, with their roles as users.info gives them.
 */
export type FakeSlackInstall = {
  team: { id: string; name: string } | null;
  enterprise?: { id: string; name: string };
  user: { id: string; admin?: boolean; owner?: boolean; orgAdmin?: boolean; orgOwner?: boolean };
};

/** Someone in a workspace, as users.info gives them (`email`: their profile's; `guest`: a single- or multi-channel guest; `external`: from a shared channel's other organisation; `bot`: an app's bot user; `refused`: the error Slack answers about them, as internal_error). */
export type FakeSlackUser = { email?: string; name?: string; guest?: boolean; external?: boolean; bot?: boolean; refused?: string };

export type SlackFake = {
  /** For SLACK_URL (Slack's authorize page and Web API both live under it), and the app's client and signing secret. */
  env: { SLACK_URL: string; SLACK_CLIENT_ID: string; SLACK_CLIENT_SECRET: string; SLACK_SIGNING_SECRET: string };
  /** A code `oauth.v2.access` exchanges for this install's bot token (a new one each exchange). */
  code(install: FakeSlackInstall): string;
  // Also `POST /_fake/next-install {forwardedFor, ...FakeSlackInstall}`: for one browser (its X-Forwarded-For), from
  // other processes: its next visit to the authorize page comes back to `redirect_uri` with a code for that install.
  /** Every Web API method called, in order, with its bot token (null for oauth.v2.access). */
  calls: { method: string; token: string | null; body: Record<string, string> }[];
  /** People users.info knows, by their Slack user id (besides each install's installer). */
  users: Map<string, FakeSlackUser>;
  /** Where interactivity payloads' `response_url` points: what's posted there (an ephemeral reply) lands in `responses`. */
  responseUrl: string;
  responses: Record<string, unknown>[];
  /** Web API methods Slack answers with a 500 (an outage), until taken out. */
  failing: Set<string>;
  /** Channels the bot isn't in (a private channel or a DM it wasn't added to): chat.postMessage there is refused, not_in_channel. */
  outside: Set<string>;
  /** Channels where chat.postMessage answers with a 500 (an outage there), until taken out. */
  failingIn: Set<string>;
  /** Web API methods whose calls Slack takes (recorded) but never answers: the connection closed, as a reset after it acted. */
  hangingUp: Set<string>;
  /** Web API methods Slack refuses, as it does: HTTP 200 with `ok: false` and this error (internal_error, missing_scope…), until taken out. */
  refusing: Map<string, string>;
  /**
   * Holds the next call of a Web API method (a test holding Slack mid-call): `reached` once it arrives, answered as usual
   * once `release` is called.
   */
  hold(method: string): { reached: Promise<void>; release(): void };
  close(): Promise<void>;
};

/** The `X-Slack-Signature` and `X-Slack-Request-Timestamp` Slack sends a request's `body` with, signed with `secret`. */
export function signSlackRequest(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): Record<string, string> {
  const signature = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  return { "x-slack-signature": `v0=${signature}`, "x-slack-request-timestamp": String(timestamp) };
}

/**
 * A local stand-in for Slack: the OAuth authorize page (`/oauth/v2/authorize`, back to `redirect_uri` with a code and
 * the `state`), and the Web API's `oauth.v2.access`, `auth.revoke`, `auth.test`, `users.info`, `views.open` and `chat.postMessage` (`/api/<method>`), answering as Slack
 * does: HTTP 200 with `ok: false` and an `error` when it refuses.
 */
export async function startSlackFake(): Promise<SlackFake> {
  const codes = new Map<string, FakeSlackInstall>();
  const tokens = new Map<string, FakeSlackInstall>();
  const nextFor = new Map<string, FakeSlackInstall>();
  const env = { SLACK_URL: "", SLACK_CLIENT_ID: "test-slack-client", SLACK_CLIENT_SECRET: "test-slack-secret", SLACK_SIGNING_SECRET: "test-slack-signing-secret" };
  const code = (install: FakeSlackInstall) => {
    const value = `slack-code-${randomUUID()}`;
    codes.set(value, install);
    return value;
  };
  const calls: SlackFake["calls"] = [];
  const failing = new Set<string>();
  const hangingUp = new Set<string>();
  const outside = new Set<string>();
  const failingIn = new Set<string>();
  const refusing = new Map<string, string>();
  const users = new Map<string, FakeSlackUser>();
  const responses: Record<string, unknown>[] = [];
  const holds = new Map<string, { arrived(): void; released: Promise<void> }>();
  const hold = (method: string) => {
    let arrived!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    holds.set(method, { arrived, released: new Promise<void>((resolve) => (release = resolve)) });
    return { reached, release };
  };

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      const url = new URL(req.url ?? "/", "http://fake");
      const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (req.method === "POST" && url.pathname === "/_fake/next-install") {
        const { forwardedFor, ...install } = JSON.parse(raw) as FakeSlackInstall & { forwardedFor: string };
        nextFor.set(forwardedFor, install);
        return send(200, {});
      }
      if (req.method === "POST" && url.pathname === "/_fake/response") {
        responses.push(JSON.parse(raw) as Record<string, unknown>);
        return send(200, { ok: true });
      }
      const forwardedFor = String(req.headers["x-forwarded-for"] ?? "");
      const next = nextFor.get(forwardedFor);
      if (req.method === "GET" && url.pathname === "/oauth/v2/authorize" && next) {
        nextFor.delete(forwardedFor);
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.search = new URLSearchParams({ code: code(next), state: url.searchParams.get("state") ?? "" }).toString();
        return res.writeHead(302, { location: back.href }).end();
      }
      const method = /^\/api\/([\w.]+)$/.exec(url.pathname)?.[1];
      if (!method) {
        return send(404, { ok: false, error: "unknown_method" });
      }
      const body = { ...Object.fromEntries(url.searchParams), ...Object.fromEntries(new URLSearchParams(raw)) };
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? null;
      calls.push({ method, token, body });
      const held = holds.get(method);
      if (held) {
        holds.delete(method);
        held.arrived();
        await held.released;
      }
      if (hangingUp.has(method)) {
        return req.socket.destroy();
      }
      if (failing.has(method)) {
        return send(500, { ok: false, error: "fatal_error" });
      }
      if (refusing.has(method)) {
        return send(200, { ok: false, error: refusing.get(method) });
      }
      if (method === "oauth.v2.access") {
        const install = codes.get(body.code ?? "");
        if (body.client_id !== env.SLACK_CLIENT_ID || body.client_secret !== env.SLACK_CLIENT_SECRET) {
          return send(200, { ok: false, error: "invalid_client" });
        }
        if (!install) {
          return send(200, { ok: false, error: "invalid_code" });
        }
        codes.delete(body.code!);
        const accessToken = `xoxb-fake-${randomUUID()}`;
        tokens.set(accessToken, install);
        return send(200, {
          ok: true,
          access_token: accessToken,
          token_type: "bot",
          scope: "commands,chat:write,chat:write.public,users:read,users:read.email",
          bot_user_id: "UBOT",
          app_id: "AFAKE",
          team: install.team,
          enterprise: install.enterprise ?? null,
          is_enterprise_install: install.team === null,
          authed_user: { id: install.user.id },
        });
      }
      const install = tokens.get(token ?? "");
      if (!install) {
        return send(200, { ok: false, error: "invalid_auth" });
      }
      if (method === "auth.revoke") {
        tokens.delete(token!);
        return send(200, { ok: true, revoked: true });
      }
      if (method === "auth.test") {
        return send(200, { ok: true, team: install.team?.name, team_id: install.team?.id, enterprise_id: install.enterprise?.id, user_id: "UBOT", bot_id: "BFAKE" });
      }
      if (method === "users.info") {
        const known = users.get(body.user ?? "");
        if (known?.refused) {
          return send(200, { ok: false, error: known.refused });
        }
        if (known) {
          return send(200, {
            ok: true,
            user: {
              id: body.user,
              team_id: known.external ? "T-ELSEWHERE" : (install.team?.id ?? install.enterprise?.id),
              real_name: known.name ?? "",
              is_restricted: Boolean(known.guest),
              is_bot: Boolean(known.bot),
              profile: { real_name: known.name ?? "", ...(known.email && { email: known.email }) },
            },
          });
        }
        const { user } = install;
        if (body.user !== user.id) {
          return send(200, { ok: false, error: "user_not_found" });
        }
        return send(200, {
          ok: true,
          user: {
            id: user.id,
            team_id: install.team?.id ?? install.enterprise?.id,
            is_admin: Boolean(user.admin),
            is_owner: Boolean(user.owner),
            ...(install.enterprise && { enterprise_user: { id: user.id, enterprise_id: install.enterprise.id, is_admin: Boolean(user.orgAdmin), is_owner: Boolean(user.orgOwner) } }),
          },
        });
      }
      if (method === "views.open") {
        return send(200, { ok: true, view: { id: `V-${randomUUID()}` } });
      }
      if (method === "chat.postMessage") {
        if (failingIn.has(body.channel ?? "")) {
          return send(500, { ok: false, error: "fatal_error" });
        }
        if (outside.has(body.channel ?? "")) {
          return send(200, { ok: false, error: "not_in_channel" });
        }
        return send(200, { ok: true, channel: body.channel, ts: `${Date.now() / 1000}` });
      }
      send(200, { ok: false, error: "unknown_method" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  env.SLACK_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { env, code, calls, users, responseUrl: `${env.SLACK_URL}/_fake/response`, responses, failing, failingIn, hangingUp, outside, refusing, hold, close: () => new Promise((resolve) => server.close(() => resolve())) };
}
