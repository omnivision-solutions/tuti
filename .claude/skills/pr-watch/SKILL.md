---
name: pr-watch
description: Stay with a pull request after opening or updating it until CI and review bots have finished on its latest commit and every finding is answered, then merge. Use before opening a PR (to run the Claude review locally), after creating one, after pushing to one, or when asked to watch, babysit or land a PR.
---

# Watch a pull request until it can land

Passing checks alone don't mean a PR is done: review bots post after CI starts, and every finding needs an answer.

Each PR gets one review bot: **CodeRabbit** (`.coderabbit.yaml`) on PRs labeled `review:coderabbit`, which `.github/workflows/review-bot.yml` adds to every PR as it opens, forks' too. **Greptile** (`greptile.json`) reviews a PR labeled `review:greptile` instead, while it has credits; neither reviews an unlabeled PR. Swap the label by hand to switch one PR: `gh pr edit <n> --remove-label review:coderabbit --add-label review:greptile` then comment `@greptileai` (Greptile doesn't start on a label alone), or back with `--remove-label review:greptile --add-label review:coderabbit` then `@coderabbitai review`. The PR's bot reviews every push, often 10–15 minutes each, and shows up as its status on the commit (`Greptile Review` or `CodeRabbit`). Greptile's "Reactivate Greptile" and "run out of review credits" notices are not findings. Out of credits, Greptile may also post nothing at all: when it has no status, review or comment on the head 20 minutes after the push or the latest `@greptileai`, or it has said it's out of credits and the label is still `review:greptile`, the digest's `BOT` line says so with the swap commands. Swap right away; don't wait for Greptile. Two self-hosted bots review every PR too, as a trial beside CodeRabbit: **PR-Agent** (`.pr_agent.toml`; a reviewer guide and code suggestions, new comments on every push) and **Kodus** (`kodus-config.yml`, rules in `.kody/rules`; inline comments). Nothing waits for them, but answer what they've posted before merging, like any bot's findings. Claude Code also reviews every push to a PR from this repository (`.github/workflows/claude-review.yml`): its `Claude review` check is pending until it's done, and its findings are inline comments from `github-actions[bot]`, answered like any bot's. Only risky PRs wait for their bot: on each push the `Risk check` job (`.github/workflows/review-risk.yml`) posts a `Review risk #<n>` status, `high` or `low` with the reason. CI and the review gate (`.github/`, this skill), the schema and migrations, and sign-in are always high; a decision model judges the rest. On a low-risk PR the digest's `BOT` line says the bot isn't needed: merge on the gate below without its review, but answer anything it has already posted. If it posts after the merge, `.github/workflows/review-late.yml` opens an issue: answer the findings on the PR and fix what holds up in a new PR. A PR with no `Review risk #<n>` status (a fork's, or before the check runs) waits for its bot. Otherwise no PR, high risk or not, except one changing the gate itself, waits longer than 30 minutes for that bot: a slow, stuck or out-of-credits reviewer never holds a merge once CI and the `Claude review` have passed on the head (Merge, below). `main` only merges when every review thread is resolved. Each push costs a review, so before opening or pushing: review your own diff for races, partial failures, retries and stale reads, run the checks AGENTS.md asks for before a push (the journeys are CI's), and push fixes together rather than one at a time.

Before opening the PR, if you have Claude Code (the `claude` CLI, signed in), run the Claude review on your commits yourself; without it, skip this step: the same prompt and model CI uses. It takes a minute for a small change and several for a large one, and prints nothing until it's done: give the Bash tool its longest timeout (10 minutes) or run it in the background. Fix what holds up, commit, and run it again, up to 3 runs, until it finds nothing worth fixing; then push. Every finding caught here is a CI round saved, and fixes often bring new findings of their own. It loads none of your settings, plugins, MCP servers, skills or memory, and can only read, close to CI's fresh reviewer. It reads your working tree, so it refuses to run until everything is committed. Set `BASE` to the lower branch when stacking.

```sh
if ! root=$(git rev-parse --show-toplevel) || ! cd "$root" || [ ! -f .github/prompts/claude-review.md ]; then
  echo "Run it inside a Tuti checkout: nothing reviewed." >&2
elif [ -n "$(git status --porcelain)" ]; then
  echo "Commit first: the review reads the working tree." >&2
elif ! git fetch -q origin || ! base=$(git merge-base "${BASE:-origin/main}" HEAD); then
  echo "Couldn't fetch or find the base: nothing reviewed." >&2
else
  { cat .github/prompts/claude-review.md
    printf '\n## This pull request\n\nBase %s, head %s. No title or description yet: judge the change by its commits.\n\n## Your earlier findings and the replies to them\n\nNone.\n' \
      "$base" "$(git rev-parse HEAD)"
  } | claude -p --model claude-opus-5-5 --setting-sources "" --settings '{"autoMemoryEnabled": false}' \
      --permission-mode default --strict-mcp-config --disable-slash-commands --no-session-persistence
fi
```

Then, also with Claude Code, run its security review: a second pass that looks only for exploitable vulnerabilities and drops what it can't confirm, about a minute, with the same isolation as the review above. It compares `HEAD` with `origin/HEAD`, which a clone sets but a fetch into an older checkout may not: the first line sets it to `main` when it's missing. It reads everything above `main`, so in a stack it reviews the lower branches too. Fix what holds up before pushing, like the review's findings.

```sh
git symbolic-ref -q refs/remotes/origin/HEAD > /dev/null || git remote set-head origin main
claude -p /security-review --model claude-opus-5-5 --setting-sources "" --settings '{"autoMemoryEnabled": false}' \
  --permission-mode default --strict-mcp-config --no-session-persistence < /dev/null
```

## Read the PR with the digest

`node .claude/skills/pr-watch/pr-digest.mjs [<n>]` (from the repo root) reads the PR's head commit once: its check runs and commit statuses, the review bot its label asks for, review threads, comments and reviews. It prints only what needs a decision, then a `VERDICT`:

| Verdict | Exit | Means |
| --- | --- | --- |
| `green` | 0 | The gate below holds, except what only you can judge (last section of it). |
| `failures` | 10 | A check or status failed on the head (`FAIL` lines). |
| `no-bot` | 13 | No `review:*` label, or Greptile is out of credits or silent: no bot reviews this PR. Add or swap the label as the `BOT` line says. |
| `open-comments` | 11 | Comments to answer, threads to resolve or a change request (`[…]` blocks). |
| `pending` | 12 | Checks or the PR's bot haven't finished on the head (`PENDING`, `BOT` lines). |
| `out-of-sync` | 20 | Your local branch, the PR head and the remote disagree, the head moved while reading, or the PR conflicts with `main`. Sync or rebase first. |

Use it instead of reading checks and comments with `gh api` or T3's `pull_request_read`, which don't say how long a bot has been running. A verdict is good only for the head it names.

## Wait without polling

- In T3 Code, call `watch_pull_request` with the PR URL and end your turn. You're woken when checks finish, someone comments or reviews, or the branch conflicts; run the digest on each wake.
- Elsewhere, run `PR_DIGEST_DEADLINE=420 node .claude/skills/pr-watch/pr-digest.mjs --watch <n>` in the foreground with the Bash tool's longest timeout (600000 ms), and again while the verdict is `pending`. It waits until nothing is pending, a new failure or comment arrives, or 7 minutes are up (its reads need the rest), then prints the digest. Never write your own sleep-and-poll loop.

## On each wake

1. **Failed checks.** Read the log before guessing: `gh run view <run-id> --log-failed` (the run id is in the `FAIL` line's URL). Fix the cause (step 3 pushes it). Before calling a failure unrelated or flaky, restore the touched files to `main`, rerun that test, and say what happened in the PR.
2. **Review comments.** Each `[…]` block is a comment with no reply from you after its latest edit, an unresolved thread, or a change request. Judge each on its merits; bots are confidently wrong often enough to check.
   - Real issue: fix it (step 3 pushes it), and check whether the same problem shows up elsewhere in the diff (other widths, other views, Back/Forward). Reply in its thread saying what changed once the fix is pushed.
   - Non-blocking (the Claude review's `**Non-blocking:**` findings): never push just for one. Fix it only if this wake pushes anyway; otherwise reply that it's left as is, and resolve the thread.
   - Wrong: reply with the evidence (code, test, docs).
   - A product decision: ask the user.
   Reply to an inline comment in its thread: `gh api repos/{owner}/{repo}/pulls/<n>/comments/<id>/replies -f body='…'`. A conversation comment or a review's own text (a person's review, or CodeRabbit's comments outside the diff and nitpicks) has no thread: answer with a new `gh pr comment` that quotes its full permalink (the digest prints it). A person's follow-up in a thread, or their edit after your reply, needs another reply; a bot's follow-ups and edits to its own comments don't.
   - Resolving: once a bot's finding is answered, or its fix is pushed and replied to (step 3), resolve that thread (CodeRabbit often resolves its own after the fix lands). Resolve one thread at a time with the id the digest prints: `gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id=<thread-id>`. `@coderabbitai resolve` resolves *all* of CodeRabbit's threads, so use it only once every one of them is handled. A person's thread is theirs to resolve: reply, and ask the user if it blocks the merge.
3. **Push once.** If steps 1 or 2 changed anything, push it all together, not one fix per push. With Claude Code, run the local review once on the fixes first, skipping what it raises that the PR's threads already answered: a fix that brings a new finding costs another round. Then send the replies from step 2 and resolve the bots' threads this push fixes (a person's thread stays theirs).
4. Repeat after every push. Each push restarts the wait: checks and bots run again on the new commit.

## Merge when all of these hold

`VERDICT green` means the first three hold on the head:

- Every check passed on the current head commit, except `Late review` and Kodus's `Kody Code Review`, which nothing waits on. A cancelled `CLA signature` job doesn't count either: a newer run replaced it.
- The PR's review bot has reviewed the PR's code, unless its `Review risk #<n>` status is low or it's been silent for 30 minutes (below). Either its status on the head commit is a success (or it said it skipped the commit; a skip at its review limit is no review, and once a PR has had a limit notice every skip of a commit it never reviewed counts as one: once the limit resets, comment `@coderabbitai review`), or **all** of these hold:
  - its status was a success on an earlier commit of this PR, and every finding from its reviews is answered;
  - every push since that commit changes only tests, docs or comments, or is a rebase onto `main` that left the PR's own code as reviewed.

  A bot that's slow, stuck or out of credits never holds a PR: 30 minutes after it was asked (the push, the PR marked ready, or the last
  `@coderabbitai review`) with no review, and with `Claude review` passed on the head, stop waiting, high risk too. The digest's `BOT` line
  says so. Note on the PR that it merged without the bot's review; findings that come later are answered then. Keep waiting for the bot where
  the Claude review was skipped (a fork's PR: nothing has read the code) or the PR changes the gate itself (`.github/`, `.claude/`, `AGENTS.md`,
  `CLAUDE.md` or `docs/design.md`: it was read by its own version of the review).

  The digest checks this down to files: if only tests and docs changed since the reviewed commit, the `BOT` line says so and it counts. Comment-only code changes and rebases it leaves `pending`, listing the changed files; judge those yourself: `git diff <reviewed-sha> <head> -- . ':!*.md' ':!docs/**' ':!e2e/**' ':!**/*.test.ts' ':!**/*.test.tsx'` shows only comment lines, or `git range-diff <reviewed-sha>...<head>` shows the PR's commits unchanged. A rebase replaces the PR's commits, so find the reviewed one in the PR's timeline. Any other change in behaviour waits for the bot's status on the head.
- Every review comment has a reply, no review thread is unresolved, and no review is "changes requested".

And one only you can check:

- The PR description still matches what the PR does.

Then `gh pr merge <n> --squash --delete-branch`, update local `main`, and in T3 Code call `unwatch_pull_request` if you're handing back to the user.

## Limits

Stop and ask the user after 20 fix rounds or 2 hours on one PR. Never resolve a person's review thread, force-push a shared branch, or bypass a required check without the user's approval.
