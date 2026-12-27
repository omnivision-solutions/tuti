import { createHmac, createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

export type GithubFake = {
  /** Use as GITHUB_URL and GITHUB_API_URL. */
  url: string;
  /** Env vars for an App that uses this fake. */
  env: Record<string, string>;
  /** The GitHub user behind an OAuth `code`, the installations they can see, and the repositories of each they can access. */
  user(code: string, installations: FakeInstallation[]): void;
  /**
   * What the next install does, like GitHub: the install page sends the browser to
   * `setupUrl` with this installation; then the authorize page sends it to the
   * given `redirect_uri` with `code` (this user, who can see the installation) and the `state`.
   */
  nextInstall(setupUrl: string, installation: FakeInstallation & { code: string }): void;
  // Also `POST /_fake/next-install {forwardedFor, setupUrl, id, account, repositories, code}`: for one browser, from other processes.
  // And `POST /_fake/next-sign-in {forwardedFor, id, login, name, email, verified}`: who that browser is when it next
  // signs in with GitHub (Continue with GitHub): the authorize page sends it back with a code for them, and
  // /user and /user/emails (that email, primary) answer for its token.
  /**
   * A pull request the App can read with an installation token: the pull request, its commits, its
   * changed files (each file's `patch` is the diff; leave it out for one GitHub finds too big) and
   * their contents at its merge commit (`merge-<number>`). Also `POST /_fake/pull-request {repo, …}`,
   * from other processes.
   */
  pullRequest(repo: string, pr: FakePullRequest): void;
  /**
   * A repository's default branch at its latest commit, as Verify reads it: the repository (its default branch), the
   * branch's commit, the tree at that commit and each file's contents there; and the commit's archive, as the docs agent
   * reads it (`/tarball/<commit>`, a gzipped tar like GitHub's, through a redirect). Contents are read at the commit or on
   * the branch, as JSON or (`Accept: application/vnd.github.raw`) as the file's bytes. Also `POST /_fake/repository {repo, …}`,
   * from other processes.
   */
  repository(repo: string, snapshot: FakeRepository): void;
  /** Every path the App read with an installation token, in order. */
  reads: string[];
  /**
   * What GitHub answers every installation token request with from now on (a 503 in an outage, say), with these headers
   * and message; null for tokens again.
   */
  answerTokens(status: number | null, answer?: { headers?: Record<string, string>; message?: string }): void;
  /** In this process only: run before each request is answered, which waits for it (a test holding GitHub); a status it gives is the answer instead (a rate limit's 403, say). Null: none. */
  beforeAnswering(hook: ((request: { method: string; path: string }) => Promise<unknown> | void) | null): void;
  /** A signed webhook delivery, as GitHub would send it. */
  webhook(event: string, payload: unknown): { body: string; headers: Record<string, string> };
  close(): Promise<void>;
};

export type FakePullRequest = {
  number: number;
  title: string;
  body?: string;
  labels?: string[];
  author?: string;
  mergedAt?: string;
  /** Not merged: still open, or closed without merging. */
  open?: boolean;
  /** Commit messages, oldest first. */
  commits?: string[];
  files?: { filename: string; previous_filename?: string; status?: string; additions?: number; deletions?: number; patch?: string; content?: string }[];
  /** Its merge commit's archive is there too (`/tarball/merge-<number>`), holding its files' contents; without it, only a `repository` snapshot's commit has one. */
  archived?: boolean;
};

export type FakeRepository = {
  commit: string;
  branch?: string;
  files: Record<string, string>;
  /** GitHub listed only part of the tree. */
  truncated?: boolean;
  /** Files whose contents GitHub fails to send (500). */
  failing?: string[];
  /** In this process only: run as the next contents request arrives (once), which is answered when it's done (a test holding a read). */
  during?: () => Promise<unknown>;
};

/** A GitHub user signing in to Tuti with GitHub; `verified` (default true) is whether GitHub verified `email`. */
export type FakeGithubSignIn = { id: number; login: string; name?: string; email: string; verified?: boolean };

export type FakeInstallation = { id: number; account: string; type?: "Organization" | "User"; repositories?: { id: number; fullName: string }[] };

/** The App's webhook secret in the fake's `env`, for signing deliveries from other processes (journeys). */
export const FAKE_GITHUB_WEBHOOK_SECRET = "test-github-webhook-secret";
const WEBHOOK_SECRET = FAKE_GITHUB_WEBHOOK_SECRET;

/** A local stand-in for GitHub: OAuth code exchange, a user's installations, signed webhooks. */
export async function startGithubFake(): Promise<GithubFake> {
  const users = new Map<string, FakeInstallation[]>();
  const pulls = new Map<string, FakePullRequest>();
  const repositories = new Map<string, FakeRepository>();
  const reads: string[] = [];
  let tokenStatus: number | null = null;
  let tokenAnswer: { headers?: Record<string, string>; message?: string } = {};
  let hook: ((request: { method: string; path: string }) => Promise<unknown> | void) | null = null;
  const signInsFor = new Map<string, FakeGithubSignIn>();
  const signIns = new Map<string, FakeGithubSignIn>();
  let globalInstall: { setupUrl: string; id: number; code: string } | undefined;
  const installsFor = new Map<string, { setupUrl: string; id: number; code: string }>();
  // The App's key pair: the app signs JWTs with the private key, the fake checks them.
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const APP_ID = "4242";
  const validJwt = (header: string | undefined) => {
    const jwt = /^Bearer (.+)$/.exec(header ?? "")?.[1];
    const [head, payload, signature] = jwt?.split(".") ?? [];
    if (!head || !payload || !signature) {
      return false;
    }
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { iss?: string; exp?: number };
    const signed = createVerify("RSA-SHA256").update(`${head}.${payload}`).verify(publicKey, signature, "base64url");
    return signed && claims.iss === APP_ID && (claims.exp ?? 0) * 1000 > Date.now();
  };
  let base = "";

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      const refused = await hook?.({ method: req.method ?? "GET", path: new URL(req.url ?? "/", "http://fake").pathname });
      const send = (status: number, body: unknown) =>
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (typeof refused === "number") {
        return send(refused, { message: "Refused" });
      }
      const url = new URL(req.url ?? "/", "http://fake");
      const install = installsFor.get(String(req.headers["x-forwarded-for"] ?? "")) ?? globalInstall;
      // For journeys in other processes: what the next install by one browser (its
      // X-Forwarded-For, which each journey person has to itself) does (see nextInstall).
      if (req.method === "POST" && url.pathname === "/_fake/next-install") {
        const next = JSON.parse(raw || "{}") as FakeInstallation & { forwardedFor: string; setupUrl: string; code: string };
        users.set(next.code, [{ id: next.id, account: next.account, type: next.type, repositories: next.repositories }]);
        installsFor.set(next.forwardedFor, { setupUrl: next.setupUrl, id: next.id, code: next.code });
        return send(200, {});
      }
      if (req.method === "POST" && url.pathname === "/_fake/next-sign-in") {
        const { forwardedFor, ...person } = JSON.parse(raw) as FakeGithubSignIn & { forwardedFor: string };
        signInsFor.set(forwardedFor, person);
        return send(200, {});
      }
      if (req.method === "POST" && url.pathname === "/login/oauth/access_token") {
        // Tuti's App flow posts JSON; sign-in (Better Auth) posts a form.
        const { code } = (req.headers["content-type"]?.startsWith("application/json") ? JSON.parse(raw || "{}") : Object.fromEntries(new URLSearchParams(raw))) as {
          code?: string;
        };
        if (code && signIns.has(code)) {
          return send(200, { access_token: `signin-${code}`, token_type: "bearer", scope: "read:user,user:email" });
        }
        return code && users.has(code) ? send(200, { access_token: `token-${code}` }) : send(200, { error: "bad_verification_code" });
      }
      const signedIn = signIns.get(/^Bearer signin-(.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "");
      if (req.method === "GET" && url.pathname === "/user" && signedIn) {
        return send(200, { id: signedIn.id, login: signedIn.login, name: signedIn.name ?? null, avatar_url: `${base}/avatars/${signedIn.id}` });
      }
      if (req.method === "GET" && url.pathname === "/user/emails" && signedIn) {
        return send(200, [{ email: signedIn.email, primary: true, verified: signedIn.verified ?? true, visibility: "private" }]);
      }
      const installationRepos = /^\/user\/installations\/(\d+)\/repositories$/.exec(url.pathname);
      if (req.method === "GET" && (url.pathname === "/user/installations" || installationRepos)) {
        const code = /^Bearer token-(.+)$/.exec(req.headers.authorization ?? "")?.[1];
        const installations = code ? users.get(code) : undefined;
        if (!installations) {
          return send(401, { message: "Bad credentials" });
        }
        const installation = installationRepos && installations.find((i) => i.id === Number(installationRepos[1]));
        if (installationRepos && !installation) {
          return send(404, { message: "Not Found" });
        }
        // Paged like GitHub, with a Link header to the next page.
        const items: unknown[] = installation
          ? (installation.repositories ?? []).map((repo) => ({ id: repo.id, full_name: repo.fullName }))
          : installations.map((i) => ({ id: i.id, account: { login: i.account, type: i.type ?? "Organization" } }));
        const perPage = Number(url.searchParams.get("per_page") ?? 30);
        const page = Number(url.searchParams.get("page") ?? 1);
        const slice = items.slice((page - 1) * perPage, page * perPage);
        const next = page * perPage < items.length ? `${base}${url.pathname}?per_page=${perPage}&page=${page + 1}` : null;
        res.writeHead(200, { "content-type": "application/json", ...(next && { link: `<${next}>; rel="next"` }) });
        res.end(JSON.stringify(installation ? { total_count: items.length, repositories: slice } : { installations: slice }));
        return;
      }
      const redirect = (to: URL) => res.writeHead(302, { location: to.href }).end();
      const installationToken = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
      if (req.method === "POST" && installationToken && tokenStatus !== null) {
        return res.writeHead(tokenStatus, { "content-type": "application/json", ...tokenAnswer.headers }).end(JSON.stringify({ message: tokenAnswer.message ?? "Refused" }));
      }
      if (req.method === "POST" && installationToken) {
        return validJwt(req.headers.authorization)
          ? send(201, { token: `installation-${installationToken[1]}` })
          : send(401, { message: "A JSON web token could not be decoded" });
      }
      const knownRepos = (installation?: number) =>
        [...users.values()]
          .flat()
          .filter((i) => installation === undefined || i.id === installation)
          .flatMap((i) => i.repositories ?? []);
      const tokenInstallation = /^Bearer installation-(\d+)$/.exec(req.headers.authorization ?? "")?.[1];
      // A repository by id: like a public repository on GitHub, any token can read it, whichever installation it's in.
      const repoById = /^\/repositories\/(\d+)$/.exec(url.pathname);
      if (req.method === "GET" && repoById && tokenInstallation) {
        const repo = knownRepos().find((r) => r.id === Number(repoById[1]));
        return repo ? send(200, { id: repo.id, full_name: repo.fullName }) : send(404, { message: "Not Found" });
      }
      // The installation's own repositories, paged like GitHub.
      if (req.method === "GET" && url.pathname === "/installation/repositories" && tokenInstallation) {
        const items = [...new Map(knownRepos(Number(tokenInstallation)).map((r) => [r.id, { id: r.id, full_name: r.fullName }])).values()];
        const perPage = Number(url.searchParams.get("per_page") ?? 30);
        const page = Number(url.searchParams.get("page") ?? 1);
        const next = page * perPage < items.length ? `${base}${url.pathname}?per_page=${perPage}&page=${page + 1}` : null;
        res.writeHead(200, { "content-type": "application/json", ...(next && { link: `<${next}>; rel="next"` }) });
        res.end(JSON.stringify({ total_count: items.length, repositories: items.slice((page - 1) * perPage, page * perPage) }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/_fake/pull-request") {
        const { repo, ...pr } = JSON.parse(raw || "{}") as FakePullRequest & { repo: string };
        pulls.set(`${repo}#${pr.number}`, pr);
        return send(200, {});
      }
      if (req.method === "POST" && url.pathname === "/_fake/repository") {
        const { repo, ...snapshot } = JSON.parse(raw || "{}") as FakeRepository & { repo: string };
        repositories.set(repo, snapshot);
        return send(200, {});
      }
      // A repository (its default branch), a branch's latest commit and the tree at a commit.
      const repoPath = /^\/repos\/([^/]+\/[^/]+)(?:\/branches\/(.+)|\/git\/trees\/([^/]+))?$/.exec(url.pathname);
      if (req.method === "GET" && repoPath && tokenInstallation) {
        reads.push(url.pathname);
        const snapshot = repositories.get(repoPath[1]!);
        const branch = snapshot?.branch ?? "main";
        if (!snapshot || (repoPath[2] && decodeURIComponent(repoPath[2]) !== branch) || (repoPath[3] && repoPath[3] !== snapshot.commit)) {
          return send(404, { message: "Not Found" });
        }
        if (repoPath[2]) {
          return send(200, { name: branch, commit: { sha: snapshot.commit } });
        }
        if (repoPath[3]) {
          const tree = Object.entries(snapshot.files).map(([path, content]) => ({ path, type: "blob", size: Buffer.byteLength(content) }));
          return send(200, { sha: snapshot.commit, tree, truncated: snapshot.truncated ?? false });
        }
        return send(200, { full_name: repoPath[1], default_branch: branch });
      }
      // A commit's archive: like GitHub, a redirect to a link that needs no token (codeload's carries its own).
      const tarballPath = /^\/repos\/([^/]+\/[^/]+)\/tarball\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && tarballPath && tokenInstallation) {
        reads.push(url.pathname);
        return redirect(new URL(`/_codeload/${tarballPath[1]}/tar.gz/${tarballPath[2]}`, base));
      }
      const codeloadPath = /^\/_codeload\/([^/]+\/[^/]+)\/tar\.gz\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && codeloadPath) {
        const commit = decodeURIComponent(codeloadPath[2]!);
        const merged = [...pulls.entries()].find(([key, pr]) => key.startsWith(`${codeloadPath[1]}#`) && pr.archived && `merge-${pr.number}` === commit)?.[1];
        const snapshot = merged ? { commit, files: Object.fromEntries((merged.files ?? []).map((file) => [file.filename, file.content ?? ""])) } : repositories.get(codeloadPath[1]!);
        if (snapshot?.commit !== commit) {
          return send(404, { message: "Not Found" });
        }
        return res.writeHead(200, { "content-type": "application/x-gzip" }).end(tarball(`${codeloadPath[1]!.replace("/", "-")}-${snapshot.commit}`, snapshot));
      }
      // A pull request, its commits and files (paged like GitHub), and a file's contents at its merge commit (or a repository's commit).
      // A repository's closed pull requests (merged ones, and ones closed without merging: `open` here), one page.
      const listPath = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url.pathname);
      if (req.method === "GET" && listPath && tokenInstallation) {
        const perPage = Number(url.searchParams.get("per_page") ?? 30);
        const page = Number(url.searchParams.get("page") ?? 1);
        const listed = [...pulls.entries()]
          .filter(([key]) => key.startsWith(`${listPath[1]}#`))
          .map(([, pr]) => ({
            number: pr.number,
            title: pr.title,
            html_url: `https://github.com/${listPath[1]}/pull/${pr.number}`,
            user: { login: pr.author ?? "octocat" },
            merged_at: pr.open ? null : (pr.mergedAt ?? "2026-10-01T12:00:00Z"),
            // Last touched when it merged (as far as the fake knows), and listed latest first, as asked.
            updated_at: pr.mergedAt ?? "2026-10-01T12:00:00Z",
          }))
          .sort((x, y) => y.updated_at.localeCompare(x.updated_at));
        reads.push(`${url.pathname}?page=${page}`);
        return send(200, listed.slice((page - 1) * perPage, page * perPage));
      }
      const pullPath = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)(\/commits|\/files)?$/.exec(url.pathname);
      const contentsPath = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(url.pathname);
      if (req.method === "GET" && (pullPath || contentsPath)) {
        if (!tokenInstallation) {
          return send(401, { message: "Requires authentication" });
        }
        reads.push(url.pathname);
        const snapshot = contentsPath && repositories.get(contentsPath[1]!);
        const ref = url.searchParams.get("ref");
        if (contentsPath && snapshot && (ref === snapshot.commit || ref === (snapshot.branch ?? "main"))) {
          const path = decodeURIComponent(contentsPath[2]!);
          void (async () => {
            const during = snapshot.during;
            snapshot.during = undefined;
            await during?.();
            if (snapshot.failing?.includes(path)) {
              return send(500, { message: "Server Error" });
            }
            const content = snapshot.files[path];
            if (content === undefined) {
              return send(404, { message: "Not Found" });
            }
            if (req.headers.accept === "application/vnd.github.raw") {
              return res.writeHead(200, { "content-type": "application/vnd.github.raw" }).end(content);
            }
            send(200, { type: "file", encoding: "base64", content: Buffer.from(content).toString("base64").replace(/.{60}/g, "$&\n") });
          })();
          return;
        }
        if (contentsPath) {
          const number = /^merge-(\d+)$/.exec(url.searchParams.get("ref") ?? "")?.[1];
          const path = decodeURIComponent(contentsPath[2]!);
          const file = pulls.get(`${contentsPath[1]}#${number}`)?.files?.find((f) => f.filename === path && f.content !== undefined);
          return file
            ? send(200, { type: "file", encoding: "base64", content: Buffer.from(file.content!).toString("base64").replace(/.{60}/g, "$&\n") })
            : send(404, { message: "Not Found" });
        }
        const pr = pulls.get(`${pullPath![1]}#${pullPath![2]}`);
        if (!pr) {
          return send(404, { message: "Not Found" });
        }
        if (!pullPath![3]) {
          return send(200, {
            number: pr.number,
            title: pr.title,
            html_url: `https://github.com/${pullPath![1]}/pull/${pr.number}`,
            body: pr.body ?? null,
            user: { login: pr.author ?? "octocat" },
            // `open`: not merged (yet).
            merged_at: pr.open ? null : (pr.mergedAt ?? "2026-10-01T12:00:00Z"),
            merge_commit_sha: `merge-${pr.number}`,
            labels: (pr.labels ?? []).map((name) => ({ name })),
          });
        }
        const items: unknown[] =
          pullPath![3] === "/commits"
            ? (pr.commits ?? []).map((message, i) => ({ sha: `c${i}`, commit: { message } }))
            : (pr.files ?? []).map(({ filename, previous_filename, status = "modified", additions = 1, deletions = 0, patch }) => ({
                filename,
                ...(previous_filename !== undefined && { previous_filename }),
                status,
                additions,
                deletions,
                ...(patch !== undefined && { patch }),
              }));
        const perPage = Number(url.searchParams.get("per_page") ?? 30);
        const page = Number(url.searchParams.get("page") ?? 1);
        const next = page * perPage < items.length ? `${base}${url.pathname}?per_page=${perPage}&page=${page + 1}` : null;
        res.writeHead(200, { "content-type": "application/json", ...(next && { link: `<${next}>; rel="next"` }) });
        res.end(JSON.stringify(items.slice((page - 1) * perPage, page * perPage)));
        return;
      }
      if (req.method === "GET" && /^\/apps\/[^/]+\/installations\/new$/.test(url.pathname) && install) {
        const back = new URL(install.setupUrl);
        back.search = new URLSearchParams({ installation_id: String(install.id), setup_action: "install" }).toString();
        return redirect(back);
      }
      const signingIn = signInsFor.get(String(req.headers["x-forwarded-for"] ?? ""));
      if (req.method === "GET" && url.pathname === "/login/oauth/authorize" && signingIn) {
        const code = randomUUID();
        signIns.set(code, signingIn);
        signInsFor.delete(String(req.headers["x-forwarded-for"]));
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", code);
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        return redirect(back);
      }
      if (req.method === "GET" && url.pathname === "/login/oauth/authorize" && install) {
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.search = new URLSearchParams({ code: install.code, state: url.searchParams.get("state") ?? "" }).toString();
        return redirect(back);
      }
      send(404, { message: "Not Found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = url;

  return {
    url,
    env: {
      GITHUB_APP_SLUG: "tuti-test",
      GITHUB_APP_CLIENT_ID: "test-client-id",
      GITHUB_APP_CLIENT_SECRET: "test-client-secret",
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      GITHUB_URL: url,
      GITHUB_API_URL: url,
      GITHUB_APP_ID: APP_ID,
      GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    },
    user: (code, installations) => users.set(code, installations),
    nextInstall(setupUrl, { id, account, type, repositories, code }) {
      users.set(code, [{ id, account, type, repositories }]);
      globalInstall = { setupUrl, id, code };
    },
    pullRequest: (repo, pr) => pulls.set(`${repo}#${pr.number}`, pr),
    repository: (repo, snapshot) => repositories.set(repo, snapshot),
    reads,
    answerTokens(status, answer = {}) {
      tokenStatus = status;
      tokenAnswer = answer;
    },
    beforeAnswering(next) {
      hook = next;
    },
    webhook(event, payload) {
      const body = JSON.stringify(payload);
      return {
        body,
        headers: {
          "content-type": "application/json",
          "x-github-event": event,
          "x-github-delivery": crypto.randomUUID(),
          "x-hub-signature-256": `sha256=${createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex")}`,
        },
      };
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

/**
 * A snapshot's files as GitHub's archive of its commit: a gzipped tar (`git archive`'s: a pax global header with the
 * commit, everything in one folder, pax extended headers for paths over 100 bytes).
 */
function tarball(folder: string, snapshot: FakeRepository): Buffer {
  const blocks: Buffer[] = [];
  const entry = (name: string, data: Buffer, type: string) => {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write(" ".repeat(8), 148);
    header.write(type, 156);
    header.write("ustar\0" + "00", 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  // Each record is "<length> <key>=<value>\n", its length counting its own digits.
  const pax = (key: string, value: string) => {
    const rest = Buffer.byteLength(` ${key}=${value}\n`);
    let length = rest + 1;
    while (String(length).length + rest !== length) {
      length = String(length).length + rest;
    }
    return Buffer.from(`${length} ${key}=${value}\n`);
  };
  entry("pax_global_header", pax("comment", snapshot.commit), "g");
  entry(`${folder}/`, Buffer.alloc(0), "5");
  for (const [path, content] of Object.entries(snapshot.files)) {
    const name = `${folder}/${path}`;
    if (Buffer.byteLength(name) > 100) {
      entry(`${folder}/PaxHeaders/${path.slice(-40)}`, pax("path", name), "x");
    }
    entry(name, Buffer.from(content), "0");
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
