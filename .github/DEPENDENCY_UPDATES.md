# Weekly dependency updates

`workflows/weekly-dependencies.yml` runs Claude Code every Monday (and by hand, from `main`, with **Run workflow**). It follows `prompts/weekly-dependencies.md`: update the npm dependencies in groups, run `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`, and write the pull request's description (what it updated, what it held back and why). One pull request, `Dependencies: weekly update`, goes up for review like any other; the database and browser suites run in its CI. While one is open, the next week's run does nothing.

## Setup

Repository secrets, set once by a maintainer.

**`CLAUDE_CODE_OAUTH_TOKEN`**: a Claude subscription's token, so runs use the subscription and no API key. On your own machine, with Claude Code installed:

```sh
claude setup-token
```

It signs in through the browser and prints a token valid for a year. Then:

```sh
gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo omnivision-solutions/tuti
```

and paste it at the prompt (it isn't echoed or saved in your shell history). The terminal wraps the long token, and copying it can add a space at the wrap; remove it, or Claude Code fails with "Not logged in". Renew it the same way before it expires; a run fails at Claude Code's step when it has. The Claude review of pull requests (`workflows/claude-review.yml`) uses the same token. Both workflows use it only when the Claude hub below doesn't answer or none of its accounts has quota (each checks with a one-token request first); the review also falls back to it when a run through the hub fails.

**The Claude hub** (optional): a CLIProxyAPI server that spreads requests over several Claude subscriptions, so one account's usage limit doesn't stop the review. It sits on a private Tailscale network. Each workflow joins that network for the length of the job as an ephemeral node tagged `tag:ci`, through a Tailscale [workload identity federation](https://tailscale.com/kb/1581) trust credential: GitHub's OIDC token is traded for a join key, so no Tailscale secret is stored. In Tailscale, make one trust credential per workflow, issuer GitHub, scope `auth_keys`, tag `tag:ci`. Pin each to this repository's immutable subject (`repo:<owner>@<owner id>/tuti@<repo id>:pull_request` for the review, `…:ref:refs/heads/main` for the weekly update) and to its workflow file with a `job_workflow_ref` claim. The tailnet policy lets `tag:ci` reach only the hubs' port, and nothing reaches `tag:ci`. Secrets:

- `TS_REVIEW_CLIENT_ID` and `TS_REVIEW_AUDIENCE`, and `TS_WEEKLY_CLIENT_ID` and `TS_WEEKLY_AUDIENCE`: the two trust credentials' client ID and audience. These aren't sensitive, but as secrets they keep the network's details out of the public logs.
- `CLIPROXY_URL`: the hub's address on the tailnet, or several hubs' addresses separated by spaces, tried in that order (`scripts/claude-hub.sh pick`), so one hub's machine being down doesn't send the jobs to the single account. The tailnet policy lets `tag:ci` reach each one's port. `CLIPROXY_API_KEY`: an API key the hub gives CI alone, so it can be revoked without touching other clients.

The weekly update uses a fine-grained personal access token (`GH_DEPENDENCY_UPDATES_PAT`)
to open its pull request so CI starts. In GitHub's **Settings → Developer settings →
Fine-grained tokens**, select the organization as resource owner and only this repository.
Grant **Contents** and **Pull requests** read and write access. Set an expiry with a reminder
to renew. Record the owner and expiry in the [private credential register](../docs/secrets.md#credential-rotation).
The Actions secret's update date doesn't tell you when the underlying token expires.
Save the token at the prompt.

```sh
gh secret set GH_DEPENDENCY_UPDATES_PAT --repo omnivision-solutions/tuti
```

For a planned replacement, verify that the new token can push a branch and open a pull
request that starts CI. A manual run of **Weekly dependency updates** can do this, but
skips publishing if a weekly PR is open or there are no changes. A skipped publish proves
nothing about the replacement.

If nothing was published, use the same replacement token for both Git and the GitHub CLI
in an isolated session. Push a temporary branch with a harmless Markdown change, open
a draft PR and check that a new pull request CI run starts on that commit. Close the PR
without merging and delete the temporary branch. Keep the token out of URLs and logs.
Revoke the previous token at its issuer only after confirming CI started with the replacement.

## Security

- Schedule and manual dispatch only, on `main`: no pull request's code runs in this workflow, so fork code never meets its secrets. Its actions are pinned by commit SHA.
- Claude Code, and every install and build script it runs, is a separate unprivileged user holding only the Claude credentials: not the runner's tokens or files, and the GitHub write token isn't in that job at all. It can't use Tailscale's local API (root only), and the tailnet lets the runner reach only the hub's port.
- The run fails before anything is published (`scripts/claude-hub.sh`, tested in `scripts/claude-hub.test.ts`) if the description or the patch (the files that get published) contains a Claude credential or the hub's address in plain text, or a binary file. That catches accidents, not an agent set on encoding a secret: the separate user, CI's own revocable hub key and the network policy limit what that could reach.
- That job hands over only a patch and the description. A fresh job applies the patch with `scripts/apply-dependency-update.sh`, which rejects the whole update if it touches workflows, agent or review-bot instructions or env files: any dot file or directory (`.github/`, `.claude/`, `.env*`, `.coderabbit.yaml`, `.greptile/`, …), and AGENTS.md, CLAUDE.md, GEMINI.md, SKILL.md, `greptile.json` and `kodus-config.yml` wherever they are, and only then uses the fine-grained token to push and open the pull request. Its test is `scripts/apply-dependency-update.test.ts`, in `pnpm test`.
- Claude's session isn't saved or uploaded, and nothing but the patch and the description is kept as an artifact (for a day).

## With Dependabot

Dependabot security updates stay on. They answer a security advisory the day it's published, with one pull request per vulnerable package, between weekly runs. The weekly update covers everything else on a schedule. They can overlap. If the weekly pull request lands first, Dependabot closes its own once the package is up to date. If Dependabot's lands first and the weekly one then conflicts in `pnpm-lock.yaml`, close the weekly one: the next run starts again from `main`.
