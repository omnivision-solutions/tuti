import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * One way in's rules (docs/plan.md, "One way in"), errors:
 * - `no-server-actions`: no `"use server"`, and no import of a `"use server"` module: features are operations, called
 *   through tRPC.
 * - `server-boundary`: pages, components, route handlers and `lib/` take from `@tuti/db` and `server/**` only
 *   `serverCaller`, operations, types and constants, so no read or write reaches the database without the check.
 */

const root = dirname(new URL(import.meta.url).pathname);
const src = join(root, "src");

/** The file an import names, if it's one of the app's own (`@/…` or relative). */
function resolveImport(from, specifier) {
  const base = specifier.startsWith("@/") ? join(src, specifier.slice(2)) : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (!base) {
    return null;
  }
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (/\.(ts|tsx)$/.test(candidate) && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const directives = new Map();
/** Whether a file starts with `"use server"`. */
function isServerActions(file) {
  if (!directives.has(file)) {
    directives.set(file, /^\s*["']use server["']/.test(readFileSync(file, "utf8")));
  }
  return directives.get(file);
}

const typeOnly = (node) => node.importKind === "type" || (node.specifiers.length > 0 && node.specifiers.every((specifier) => specifier.importKind === "type"));

const noServerActions = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const file = context.filename;
    const report = (node, message) => context.report({ node, message });
    return {
      ExpressionStatement(node) {
        if (node.directive === "use server") {
          report(node, 'No "use server": a server action\'s ID changes with every build. Call the operation through tRPC (docs/plan.md, "One way in").');
        }
      },
      ImportDeclaration(node) {
        if (typeOnly(node)) {
          return;
        }
        const target = resolveImport(file, node.source.value);
        if (!target) {
          return;
        }
        if (isServerActions(target)) {
          report(node, `${relative(src, target)} is a "use server" module: call the operation through tRPC instead (docs/plan.md, "One way in").`);
        }
      },
    };
  },
};

/** Named in the warning: what only trusted server code calls. */
const OPERATION_INTERNALS = new Set(["runOperation", "procedureFor", "authorize", "checked"]);

/**
 * Exempt by name, each for its reason, and only for the imports it names (docs/plan.md, "One way in"): the routes that
 * serve operations, the routes left as they are, signing in itself, and proxy.ts's gate and routing reads.
 */
const EXEMPT = [
  // Serve operations rather than call them: REST, MCP, the spec, the API docs.
  { files: /^src\/app\/api\/(v1|mcp|docs)\//, imports: /^server\/(api-auth|operations\/.+|trpc\/context)\.ts$/ },
  // tRPC's own route serves the router: its context and the router itself.
  { files: /^src\/app\/api\/trpc\/\[trpc\]\/route\.ts$/, imports: /^server\/trpc\/(context|router)\.ts$/ },
  // Routes that stay routes (T10) acting for the team: the caller from the context function (the cookie session), then
  // createCaller. Code changes' email buttons.
  { files: /^src\/app\/app\/\(workspace\)\/\[project\]\/code-changes\/\[id\]\/act\/route\.ts$/, imports: /^server\/(session|trpc\/context)\.ts$/ },
  // Routes that stay routes (T10): the GitHub connect flow keeps its guards against other sites (the same-site check,
  // the signed state and cookies, server/github-connect.ts); who may connect is the router's.
  { files: /^src\/app\/api\/github\/(install|setup|use|callback)\/route\.ts$/, imports: /^server\/github-connect\.ts$/ },
  // Left as they are: the job endpoints, the public widget feed, signed email links, webhooks (Slack's interactivity too), health, widget.js, media,
  // plans, the licence refresh, AppSumo's redirect, the sign-in card.
  {
    files:
      /^src\/app\/(api\/(autopilot\/due|inbox\/due|widget\/latest|stripe\/webhook|github\/webhook|slack\/interactivity|appsumo\/webhook|appsumo\/redirect|email\/events|inbound\/email|health|widget\.js|media|plans|license\/refresh)\/|portal\/\[project\]\/\(site\)\/(changelog\/subscription\/(confirm|emails-on|unsubscribe)|unsubscribe\/confirm)\/|app\/\(account-pages\)\/(auth\/card\.png|admin\/email\/resume\/confirm)\/)/,
    imports: /./,
  },
  // Left as they are too ("Routes that stay routes": email links with their own signed token), the pages those links
  // open, for their token's own read only (what it names, for whoever holds it, before its route acts); their other
  // imports warn as anywhere. The unsubscribe page: whose opt-out the token is.
  { files: /^src\/app\/portal\/\[project\]\/\(site\)\/unsubscribe\/page\.tsx$/, imports: /^server\/unsubscribe\.ts$/ },
  // The changelog subscription's page: the subscription or the confirmation request its link's token names.
  { files: /^src\/app\/portal\/\[project\]\/\(site\)\/changelog\/subscription\/page\.tsx$/, imports: /^server\/changelog-subscription\.ts$/ },
  // A team invite's link (/app/auth/invite/<token>), opened signed out too: what its token names, whether whoever opens
  // it is signed in (and as whom), and whether they're on that team already. Accepting is invitations.accept.
  { files: /^src\/app\/app\/\(account-pages\)\/auth\/invite\/\[token\]\/page\.tsx$/, imports: /^server\/(invitation-lookup|session)\.ts$/ },
  // The operator's resume page: the paused project the token names, and its portal's address.
  { files: /^src\/app\/app\/\(account-pages\)\/admin\/email\/resume\/page\.tsx$/, imports: /^(@tuti\/db|server\/custom-domains\.ts)$/ },
  // tuti.so/app/license, opened signed out from an installation's "Get a licence": what its link names (the installation
  // and project's licence, and whether that installation is Tuti's own), and what a licence sells for. Buying is
  // licenseCheckout.start.
  { files: /^src\/app\/app\/\(account-pages\)\/license\/page\.tsx$/, imports: /^(@tuti\/db|server\/(license|license-sales|license-server)\.ts)$/ },
  // Routes that stay routes (T10): the caller from the context function (the cookie session, and until T11 the mobile
  // app's token as api-auth.ts reads it), then createCaller; the streams also need the stream itself.
  { files: /^src\/app\/api\/live\/route\.ts$/, imports: /^server\/(api-auth|live|session|trpc\/context)\.ts$/ },
  // The API reference's Try it: what a reader may try is the router's (its caller from the context function); the route
  // sends it, with its own limits and checks (server/api-try.ts).
  { files: /^src\/app\/portal\/\[project\]\/\(site\)\/help\/\[slug\]\/\[operation\]\/try\/route\.ts$/, imports: /^server\/(api-try|trpc\/context)\.ts$/ },
  // The widget's Messages stream: its caller from the context function, the stream itself, and who hears a change.
  { files: /^src\/app\/api\/widget\/live\/route\.ts$/, imports: /^server\/(live|trpc\/context|widget-person)\.ts$/ },
  // The widget script's What's new on a customer's site: its caller from the site's SSO token (ssoContext), the one place
  // that token counts as a caller.
  { files: /^src\/app\/api\/widget\/seen\/route\.ts$/, imports: /^server\/trpc\/context\.ts$/ },
  // The portal's files (robots.txt, the changelog's feed, the sitemap, llms.txt and llms-full.txt, its pages' Markdown):
  // read through the router from the context function (server/portal-files/serve.ts).
  {
    files:
      /^src\/app\/portal\/\[project\]\/\(site\)\/(robots\.txt|sitemap\.xml|changelog\/rss\.xml|llms\.txt|llms-full\.txt|help\/\[slug\]\/md|help\/\[slug\]\/\[operation\]\/md|changelog\/\[number\]\/md|feedback\/\[board\]\/\[post\]\/md)\/route\.ts$/,
    imports: /^server\/portal-files\/serve\.ts$/,
  },
  // The portal's frame renews its project's licence key from tuti.so, at most daily: a save, not a read, so not portal.frame's.
  { files: /^src\/app\/portal\/\[project\]\/\(site\)\/layout\.tsx$/, imports: /^server\/license-renewal\.ts$/ },
  // The link card: its caller from the context function, the card through the router, drawn by server/portal-files/card.ts.
  { files: /^src\/app\/portal\/\[project\]\/\(site\)\/og\/\[\[\.\.\.path\]\]\/route\.tsx$/, imports: /^server\/portal-files\/(serve|card)\.ts$/ },
  // Signing in itself, built from server/auth: Better Auth's handler and the hand-offs on both sides.
  { files: /^src\/app\/(api\/auth\/|portal\/\[project\]\/\(site\)\/(continue|sso)\/route\.ts$|app\/\(account-pages\)\/auth\/continue\/page\.tsx$)/, imports: /^server\/auth\// },
  // Sign-in and sign-up on the way back to a portal (their `next` is the hand-off's /app/auth/continue): that portal's name.
  { files: /^src\/app\/app\/\(account-pages\)\/with-pitch\.tsx$/, imports: /^server\/auth\/portal-handoff\.ts$/ },
  // A password reset's link (/app/auth/reset-password?token=…), opened signed out: the account its token names.
  // Setting the password is passwordResets.complete.
  { files: /^src\/app\/app\/\(account-pages\)\/auth\/reset-password\/page\.tsx$/, imports: /^server\/sign-in-link-lookup\.ts$/ },
  // A portal's sign-in link (<portal>/sign-in/link?token=…), opened from its email: the address and portal its token names,
  // to confirm before signing in (SignInLinkConfirm signs in).
  { files: /^src\/app\/portal\/\[project\]\/\(site\)\/sign-in\/link\/page\.tsx$/, imports: /^server\/sign-in-link-lookup\.ts$/ },
  // The app's side of the portal's hand-off (/app/auth/continue): who's signed in, and the portal's address it shows and
  // sends them to; "Continue as" itself is portalHandoff.continue.
  { files: /^src\/app\/app\/\(account-pages\)\/auth\/continue\/page\.tsx$/, imports: /^server\/(session|custom-domains)\.ts$/ },
  // proxy.ts: its gate in front of a private portal (the reader and team function, server/auth/portal-readers.ts) and
  // its routing reads (an off product's pages are missing: server/portal-products.ts), and the articles' pages this server
  // has made already (server/kept-pages.ts).
  {
    files: /^src\/proxy\.ts$/,
    imports: /^server\/(custom-domains|docs-queries|kept-pages|portal-redirects|language-addresses|portal-products|auth\/portal-readers|auth\/preview-session)\.ts$/,
  },
];

const serverBoundary = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const file = relative(root, context.filename);
    if (!/^src\/(app|components|lib|hooks)\/|^src\/proxy\.ts$/.test(file) || /\.test\.tsx?$/.test(file)) {
      return {};
    }
    const exempt = (target) => EXEMPT.some((rule) => rule.files.test(file) && rule.imports.test(target));
    return {
      ImportDeclaration(node) {
        if (typeOnly(node)) {
          return;
        }
        const values = node.specifiers.filter((specifier) => specifier.importKind !== "type");
        if (node.source.value === "@tuti/db") {
          if (values.some((specifier) => specifier.imported?.name === "prisma") && !exempt("@tuti/db")) {
            context.report({ node, message: "No Prisma here: read through serverCaller() and save through tRPC, so every read and write is checked." });
          }
          return;
        }
        const target = resolveImport(context.filename, node.source.value);
        const path = target && relative(src, target);
        // "use server" modules: no-server-actions says so.
        if (!path?.startsWith("server/") || isServerActions(target) || exempt(path)) {
          return;
        }
        if (path === join("server", "trpc", "server.ts")) {
          return;
        }
        // From operations: their types and constants (MAX_AI_NAME), never a run or a helper that reads the database.
        if (path.startsWith(join("server", "operations") + "/")) {
          const read = values.find((specifier) => specifier.type !== "ImportSpecifier" || !/^[A-Z][A-Z0-9_]*$/.test(specifier.imported?.name ?? ""));
          if (read) {
            const name = read.imported?.name ?? read.local.name;
            context.report({
              node,
              message: OPERATION_INTERNALS.has(name)
                ? `${name} is for trusted server code: call the operation through serverCaller() or tRPC.`
                : `${name}: only types and constants come from operations here. Read through serverCaller() and save through tRPC.`,
            });
          }
          return;
        }
        context.report({ node, message: `${path} is the server layer: read through serverCaller() and save through tRPC (a pure helper moves to lib/).` });
      },
    };
  },
};

// `pnpm lint` keeps a file's result until the file, the config or a plugin's version changes. This plugin's version is this file's content,
// so an edited rule checks every file again.
// These rules also read the files a file imports, which the cache doesn't watch: an error still shown after its cause was fixed in an imported
// file, or a pass kept from before the `server/` file it names existed, goes with `rm -r apps/web/node_modules/.cache/eslint`. CI keeps no cache,
// so it always checks every file.
const version = createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex").slice(0, 16);
export const tuti = { meta: { name: "tuti", version }, rules: { "no-server-actions": noServerActions, "server-boundary": serverBoundary } };
