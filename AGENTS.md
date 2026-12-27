# Tuti

Open-source feedback, roadmap and changelog tool. The plan and its checklist live in
`docs/plan.md`; tick items in the PR that delivers them. Design rules: `docs/design.md`.

## Checks

| Command | What it runs |
| --- | --- |
| `pnpm test` | Unit tests (Vitest). Offline: no database, OpenAI or Hatchet, whatever is in `.env` |
| `pnpm test:db` | Database tests (`*.db.test.ts`): operations and jobs against a Postgres in Docker that stays running for the next run (`docker rm -f $(docker ps -aq --filter label=tuti=test-postgres)` to start over); each test file gets its own database |
| `pnpm test:e2e` | Browser journeys (Playwright, `e2e/`) against the production build, a throwaway Postgres and inline jobs; portals on `<project>.localhost`. Ports 3200 (a self-hosted server), 3201 (Tuti's cloud, selling plans) and 3202 (the cloud with a free trial); set `E2E_PORT` (it and the next two ports) to run two checkouts at once. Needs Docker and `pnpm exec playwright install chromium` once |
| `pnpm test:live` | Real services, by hand: code changes' evaluation set against the decision model (the gate and posts; the config file's `autopilot.decisions.model` at `TUTI_CONFIG`, or the default) and Autopilot's docs agent (the help center's edits and new articles, on the set's fixture repositories), with `OPENAI_API_KEY` (an OpenRouter key). Skipped without the keys: not run, never passed. CI doesn't run it |
| `pnpm typecheck` | TypeScript across the monorepo |
| `pnpm lint` | ESLint |
| `pnpm build` | Production builds |

CI runs all of them on every PR, except that a PR changing only Markdown files runs just the unit tests (some check docs against the code), the secret scan, the workflow audit and the reviews; the Docker images build only for a PR changing their inputs. Before pushing, run `pnpm typecheck`, `pnpm lint`, `pnpm test` and the database tests your change touches. Leave the journeys, new or changed ones too, to CI with the app's production build they need: one build takes 4–6 GB of memory, and parallel builds on one machine stall each other. Run a journey locally only to debug one that failed in CI, to reproduce a flake, or for an area's test cleanup (`.claude/skills/test-audit/CAMPAIGN.md`). A bug fix's journey check, a new journey or a step added to one, proves it fails in CI too: commit and push the check alone to a draft PR (CI runs on drafts, reviews skip them) and wait for its journeys to fail; then commit the fix, run the local review (it stands in for the one before opening), push, mark the PR ready and name the red run in it. The marketing site's build stays local (see Tests).

## Tests

- Every change that alters behaviour comes with a test that fails without it. Bug fixes start with that failing test.
- A test earns its CI time: before adding or keeping one, and before fixing a flaky one, follow `.claude/skills/test-audit/SKILL.md` (one owner per contract, no test-only seams; flakes fixed at their cause, never with timeouts, retries or sleeps).
- Tests are deterministic and offline. External services get a local fake (see `@tuti/testkit`), never a real key; background jobs run with `JOBS_DRIVER=inline`.
- Database tests get a fresh database per file, so they need no cleanup. Use the helpers in `apps/web/src/test/helpers.ts` (`signUp`, `actAs`, `createProject`, …) and call operations through the router with `call` (`apps/web/src/test/call.ts`). Never point tests at a shared or production database.
- A feature is an operation (`apps/web/src/server/operations`): defined once, and the app, the mobile app, REST and MCP all call it through the router (tRPC; pages read through `serverCaller()`). Who's calling is worked out only in the router's context, and whether they may only in its middleware: an operation checks nothing itself. An operation's input only gains optional fields, since released apps keep calling it. A new operation needs a row in the authorization matrix (`apps/web/src/server/authorization.db.test.ts`: `procedures` by role, or `PUBLIC_PROCEDURES` or `PORTAL_PROCEDURES` for one anyone may call) and a case in the operations matrix (`apps/web/src/server/operations/operations.db.test.ts`); typecheck fails until it has both. Its import in `operations/index.ts`, its row in `procedures` and its case in the operations matrix go in sorted order (by character code, as JavaScript sorts strings), not at the end (`sorted-lists.test.ts` checks).
- An owners' and admins' page lives under `customize/`, `settings/(admin)/` or `setup/` in `apps/web/src/app/app/(workspace)/[project]/`: `pages-authorize.db.test.ts` opens only those as a member (its `adminOnly`), so one anywhere else is never checked to refuse them.
- After a tRPC save, call `router.refresh()` inside the save's transition or action, before it returns; a refresh after it returns leaves a window.
- Emails the app sends land in a local SMTP fake: in database tests read them with `mailbox` (`apps/web/src/test/mailbox.ts`), in journeys with `latestEmailTo` (`e2e/mail.ts`).
- Test data uses `e2e-…@example.com` emails.
- Journeys import `test` from `e2e/fixtures.ts`: it closes manually created browser contexts after each test, so sessions, live streams and pages do not accumulate on a worker. Set `E2E_CPU_THROTTLE=4` to exercise helper-created sessions with 4× CPU throttling.
- A change to a user-facing flow updates its journey in `e2e/` (or adds one). Journeys run side by side, even those in one file, so each makes its own project and data; a file whose journeys act on every project (`runAutopilot`) runs them one at a time (`test.describe.configure({ mode: "default" })`). While a dialog is open the page behind it is hidden from role queries, so after a dialog action wait for its result (a toast, the URL) before asserting that something is gone. Journeys save numbered screenshots with `checkpoints()`; CI uploads them by name in the `e2e-screenshots-*` artifacts, one per shard.
- Marketing pages (`apps/marketing`, tuti.so's site) get no tests; check them with a build and a screenshot. Journeys run the app alone, where `/` is the app.

## Database migrations

- A deploy runs the previous release beside the new schema for a while: the web container applies migrations when it starts, while the old web container and the worker keep running, and self-hosters update the same way. Prisma reads every column it knows about, so each migration must keep working with the previous release's code. Add tables, nullable or defaulted columns, and enum values first; drop, rename, retype or make columns required only in a later release, once no released code uses them.
- `packages/db/src/migrations.test.ts` fails on those statements. When one is safe (nothing released reads it any more), put a `-- Previous release: <why it's safe>` comment directly above it.
- A migration that creates a table also runs `ALTER TABLE "<table>" SET (autovacuum_analyze_scale_factor = 0.01);` (`packages/db/src/statistics.db.test.ts` checks): every project shares the tables, and at Postgres's own 10% a new or growing project can stay out of their statistics for months, its pages planned for one row.

## Pull requests

- One topic per PR, small enough to review in a few minutes. Squash-merged into `main`.
- A UI change covers one screen per PR. Every screen and window width adds edge cases, and each one the review finds costs a push and another ~12-minute CI run, so a PR spanning several screens can take hours to land. Split anything bigger.
- The description says **Why**, **What changed**, and **How tested**. Why is the product reason: what was wrong and what this changes, never `<name> wants` or a briefing about a named person; the maintainer is the author. Describe results in words; don't paste tool output.
- New user-facing text: quote it in the description and say why it's needed.
- UI changes: include a screenshot of the changed screen.
- A UI change built from a mock (a mockup, a Juice page, a picked option): before opening the PR, and again after each push that changes the screen, screenshot what you built beside the mock, at the same width and mode, in every mode the screen has (light and dark; the marketing site is light only) and at every width the mock shows. List every difference, fix the ones that can be fixed, and name the rest in the PR with why. Check the states the mock doesn't show too: selected, hover, long labels, large numbers, other languages.
- A failing check you believe is unrelated: prove it by restoring the touched files to `main` and rerunning that test; say so in the PR.
- Before opening a PR, if you have Claude Code, run the local Claude review in `.claude/skills/pr-watch/SKILL.md` and fix what holds up; without it, skip that step. After opening it, follow that skill: stay with it until checks and review bots finish and every finding is answered. A PR whose `Review risk #<n>` status is low doesn't wait for its review bot (CodeRabbit); its findings after the merge open an issue to answer. One more exception, spelled out there: once the PR's review bot has passed the PR's code, pushes that only change tests, docs or comments (or rebase without changing the PR's code) can merge on green checks without waiting for its next review.

## Public repository

Tuti is open source: everything tracked, and every commit message, PR, issue and comment, is public. No secrets, `.env` files, real user data, or anything that identifies a person, machine or account: local paths, usernames, private hostnames, account emails, signing identities, legal entity names, or account, project, key, issuer or tenant ids. Use placeholders. No business metrics either (analytics, traffic, click-through, conversion, signup, revenue or star-growth numbers): give the product reason in words, even when data motivated the change.

CI runs pull requests from forks, so it must never need secrets, and workflows never check out or run a pull request's code under `pull_request_target` (it has write access and secrets). GitHub blocks `pull_request_target` on public repositories unless an Actions policy allows it: this repository's policy (Settings → Actions → Policies) lists the workflow files that use it, each with every event it runs on, so a new one, or a new trigger on a listed one, is added there or fails at startup.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
