#!/usr/bin/env node
// Collapses a pull request's checks, review bot and review comments into a few
// lines and a VERDICT, applying the merge gate in SKILL.md. Ported from
// https://github.com/elie222/rakazo (.agents/skills/pr-watch/pr-digest).
//
//   pr-digest.mjs [PR]          one observation of the PR's head commit
//   pr-digest.mjs --watch [PR]  wait until nothing is pending or something new needs an answer
//
// Exit: 0 green · 10 failures · 11 open-comments · 12 pending · 13 no-bot · 20 out-of-sync · 1 error
import { execFile, execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// The label .github/workflows/review-bot.yml puts on a PR, and the check (or status) its bot posts.
const BOTS = { "review:coderabbit": "CodeRabbit", "review:greptile": "Greptile Review" };
// Paths SKILL.md's reviewed-commit exception lets change after the bot's review.
// The review gate and the rules it reads: a PR changing them is reviewed by its own version, so that pass alone never merges it.
const GATE = /^\.github\/|^\.claude\/skills\/pr-watch\/|(^|\/)(AGENTS|CLAUDE)\.md$|^docs\/design\.md$/;
const TESTS_OR_DOCS = /\.md$|^docs\/|^e2e\/|\.test\.tsx?$/;
const PASSED = ["success", "neutral", "skipped"];
// Greptile out of credits says so, or posts nothing at all: either way, move the PR to CodeRabbit.
const LOCKOUT = /Reactivate Greptile|^Your organization has run out of review credits/;
const SILENT_AFTER = 20 * 60_000;
// A review bot that's slow or out of credits never holds a PR once the Claude review has passed: its late findings are answered after the merge.
const SLOW_AFTER = 30 * 60_000;
const EXIT = { green: 0, failures: 10, "open-comments": 11, pending: 12, "no-bot": 13, "out-of-sync": 20 };

/**
 * The PR's Review risk status's description when it's low against the PR's current base
 * (.github/workflows/review-risk.yml): the PR needn't wait for its bot. A low judged against
 * another base (a stacked PR just moved to main, before the check runs again) doesn't count.
 */
function lowRisk(statuses, pr) {
  const risk = statuses.find((s) => s.context === `Review risk #${pr.number}`);
  if (risk?.state === "success" && risk.description?.startsWith(`low (base ${pr.baseRefName}):`)) return risk.description;
}

/** The bot's result on one commit: success, pending, missing, or the failing conclusion. */
export function botState(name, runs, statuses) {
  const run = runs.find((r) => r.name === name);
  if (run) return run.status !== "completed" ? "pending" : PASSED.includes(run.conclusion) ? "success" : run.conclusion;
  return statuses.find((s) => s.context === name)?.state ?? "missing";
}

// When CodeRabbit last said it was rate limited ("Review limit reached", "Rate limit exceeded"): the edit time, as it
// reuses one comment each time it hits a limit.
function limitNotice(conversation) {
  const notices = conversation.filter(
    (c) => c.user.login === "coderabbitai[bot]" && (c.body.includes("rate limited by coderabbit.ai") || c.body.includes("Review limit reached")),
  );
  return Math.max(-Infinity, ...notices.map((c) => Date.parse(c.updated_at)));
}

// At its review limit CodeRabbit passes a commit without reviewing it (a skipped or neutral check, or a success
// status) and posts a notice. Such a pass on a commit it never reviewed is no review.
function coderabbitLimited(sha, runs, statuses, conversation, reviews) {
  const run = runs.find((r) => r.name === "CodeRabbit");
  const status = statuses.find((s) => s.context === "CodeRabbit");
  if (run ? run.conclusion === "success" : status?.state !== "success") return false;
  // A status says what happened; a review that found nothing posts no PR review to match.
  if (!run && /Review completed/i.test(status.description ?? "")) return false;
  // A reply in a review thread is recorded as a review with no body; only a review with one is CodeRabbit reviewing.
  const coderabbit = reviews.filter((r) => r.user.login === "coderabbitai[bot]" && r.body);
  if (coderabbit.some((r) => r.commit_id === sha)) return false;
  // CodeRabbit's check says so when the limit was the reason.
  if (/rate limited/i.test(run?.output?.title ?? "")) return true;
  // But it also skips pushes at the limit as plain "Review skipped", without touching its notice or ending it with a
  // review, so once a PR has a notice every skip of a commit CodeRabbit never reviewed counts: it errs on waiting.
  return limitNotice(conversation) > -Infinity;
}

/** botState, with a pass CodeRabbit gave commit `sha` at its review limit counted as "limited". */
export function reviewState(name, sha, runs, statuses, conversation, reviews) {
  const state = botState(name, runs, statuses);
  return state === "success" && name === "CodeRabbit" && coderabbitLimited(sha, runs, statuses, conversation, reviews) ? "limited" : state;
}

// Status chrome, not findings: CodeRabbit's walkthrough, its replies to a review request and its review headers (unless
// they carry comments outside the diff, or nitpicks), Greptile's summary and lockout notice, the E2E screenshots comment (scripts/publish-screenshots.sh) and
// bare requests for a review (review-bot.yml's or a person's).
function isNoise({ user, body }) {
  // A bare request for a review, by anyone: the bot's review answers it.
  if (["@greptileai", "@coderabbitai review"].includes(body.trim())) return true;
  if (user.type !== "Bot") return false;
  if (user.login === "coderabbitai[bot]")
    return (
      /^(<!-- coderabbit-ai-generated:v1 -->\s*)?<!-- This is an auto-generated comment: (summarize|rate limited) by coderabbit\.ai -->/.test(body) ||
      (body.includes("Actionable comments posted") && !/(Outside diff range|Nitpick) comments \(/.test(body)) ||
      /^(<!-- coderabbit-ai-generated:v1 -->\s*)?<!-- This is an auto-generated reply by CodeRabbit -->\s*<!-- CodeRabbit review command invocation:/.test(body)
    );
  if (user.login === "greptile-apps[bot]")
    return /^(<h3>Greptile Summary<\/h3>|<!-- greptile_summary -->)/.test(body) || LOCKOUT.test(body);
  if (user.login === "github-actions[bot]")
    return body.startsWith("<!-- tuti-e2e-screenshots -->");
  return false;
}

// Bots edit their comments for bookkeeping ("Addressed in commit", reply markers); only a person's edit reopens one.
const since = (c) => (c.user.type === "Bot" ? c.created_at : c.updated_at);

// Bots pad bodies with HTML comments, collapsed sections and badges; the prose around them is the finding.
// A review keeps its collapsed sections: CodeRabbit puts the findings outside the diff in them.
function clean(body, keepDetails = false) {
  let text = (body ?? "").replace(/<!--[\s\S]*?-->/g, "");
  for (let i = 0; i < 6 && !keepDetails; i++) text = text.replace(/<details>(?:(?!<details>)[\s\S])*?<\/details>/g, "");
  return text
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/[\x00-\x1f\x7f-\x9f\s]+/g, " ")
    .trim()
    .slice(0, 400);
}

// A renamed file counts at both paths: moving code into docs/ still changes the code.
const paths = (earlier) => earlier.files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));

/** Why Greptile won't review the head: a lockout notice since it was last asked or reviewed, or silence since the push (its checks' start) or the latest @greptileai. */
function greptileGone({ head, runs, conversation, reviews, now }) {
  const at = (c) => Date.parse(c.submitted_at ?? c.created_at);
  const latest = (items) => Math.max(-Infinity, ...items.map(at));
  const greptile = [...conversation, ...reviews].filter((c) => c.user.login === "greptile-apps[bot]");
  const lockouts = greptile.filter((c) => LOCKOUT.test(c.body ?? ""));
  const mentioned = latest(conversation.filter((c) => /^@greptileai\b/.test(c.body)));
  // Asked again, or reviewing or commenting again: it may have credits now.
  const back = Math.max(mentioned, latest(greptile.filter((c) => !lockouts.includes(c))));
  if (lockouts.some((c) => at(c) > back)) return "it can't review (out of credits)";
  // Until a check on the head has started, the push time is unknown: an older @greptileai can't time it.
  const starts = runs.map((r) => Date.parse(r.started_at)).filter(Number.isFinite);
  const asked = starts.length ? Math.max(mentioned, Math.min(...starts)) : NaN;
  // A late review of an earlier commit doesn't answer for the head.
  const answered = greptile.some((c) => (c.commit_id ?? head) === head && at(c) > asked);
  if (Number.isFinite(asked) && now - asked > SILENT_AFTER && !answered)
    return `silent for ${Math.round((now - asked) / 60_000)} minutes since the push or @greptileai`;
}
const links = (body) => (body.match(/https?:\/\/[^\s<>"()[\]]+/g) ?? []).map((url) => url.replace(/[.,;:!?]+$/, ""));

/**
 * Applies the merge gate to one observation of the PR's head. `earlier` is the
 * newest earlier commit the bot passed on ({ sha, files }: the compare API's files
 * changed since), given only when the bot hasn't passed on the head.
 */
export function digest({ pr, viewer, local, headMoved, runs: allRuns, statuses, threads, inline, conversation, reviews, earlier, files = [], now }) {
  const head = pr.headRefOid;
  // Not checks to wait for: review-late.yml's job runs on each bot review and acts only once the PR has merged,
  // Kodus, on trial, posts its review as a check that nothing waits on (its comments are answered all the same),
  // and cla.yml's job checks every open PR, so a newer run often cancels a waiting one: a cancelled one isn't a failure.
  // Running or failed, the job still counts; and wherever it ran (or was skipped), the head's "CLA" status is what's
  // waited for.
  const runs = allRuns.filter(
    (r) => !["Late review", "Kody Code Review"].includes(r.name) && !(r.name === "CLA signature" && r.conclusion === "cancelled"),
  );
  const lines = [`PR #${pr.number} · ${pr.headRefName} · ${pr.mergeable} · head ${head.slice(0, 8)}`];
  if (pr.state !== "OPEN") return { lines: [...lines, `VERDICT ${pr.state.toLowerCase()}`], verdict: pr.state.toLowerCase(), keys: [], pending: 0 };

  const sync = [];
  if (headMoved) sync.push("the head moved during this observation");
  if (local && (local.sha !== head || (local.upstream && local.upstream !== head)))
    sync.push(`local ${local.sha.slice(0, 8)}, upstream ${local.upstream.slice(0, 8) || "none"}, PR ${head.slice(0, 8)}`);
  if (pr.mergeable === "CONFLICTING") sync.push("conflicts with the base branch: rebase");
  for (const reason of sync) lines.push(`OUT OF SYNC ${reason}`);

  const failed = [
    ...runs.filter((r) => r.status === "completed" && !PASSED.includes(r.conclusion)).map((r) => `${r.name} [${r.conclusion}] ${r.html_url}`),
    ...statuses.filter((s) => s.state === "failure" || s.state === "error").map((s) => `${s.context} [${s.state}] ${s.target_url ?? ""}`),
  ];
  const pending = [...runs.filter((r) => r.status !== "completed").map((r) => r.name), ...statuses.filter((s) => s.state === "pending").map((s) => s.context)];
  if (allRuns.some((r) => r.name === "CLA signature") && !statuses.some((s) => s.context === "CLA")) pending.push("CLA");
  // Right after a push nothing has registered yet: that's not a pass.
  if (runs.length === 0) pending.push("(no checks yet)");
  const counts = {};
  for (const r of runs) counts[r.conclusion ?? "pending"] = (counts[r.conclusion ?? "pending"] ?? 0) + 1;
  lines.push(`checks ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(" · ") || "none"}`);
  for (const f of failed) lines.push(`FAIL ${f}`);

  // A missing bot status is not a pass: the PR's bot must have passed on the head, or on
  // an earlier commit with only tests and docs changed since.
  const label = pr.labels.map((l) => l.name).find((name) => name in BOTS);
  const bot = BOTS[label];
  let atLimit = false;
  const limited = bot && reviewState(bot, head, runs, statuses, conversation, reviews) === "limited";
  const state = bot && (limited ? "missing" : botState(bot, runs, statuses));
  const low = lowRisk(statuses, pr);
  const reviewed = earlier && paths(earlier).every((f) => TESTS_OR_DOCS.test(f));
  // The Claude review has to have read the head, not been skipped (forks', drafts'): something always has. It starts when the
  // bot is asked (a push, or a draft marked ready, whose CI ran earlier), so the wait counts from there, or from the last time someone asked again.
  const claude = runs.find((r) => r.name === "Claude review" && r.conclusion === "success");
  const askedAgain = conversation.filter((c) => /^@(coderabbitai review|greptileai)\b/.test(c.body.trim())).map((c) => Date.parse(c.created_at));
  const waited = claude ? now - Math.max(Date.parse(claude.started_at), ...askedAgain) : 0;
  const slow = bot && waited > SLOW_AFTER && !paths({ files }).some((f) => GATE.test(f)) && ["missing", "pending"].includes(state) && !reviewed && Math.round(waited / 60_000);
  const gone = bot === BOTS["review:greptile"] && state === "missing" && !reviewed && !low && !slow && greptileGone({ head, runs, conversation, reviews, now });
  if (low && state !== "success") {
    // Its findings after the merge become an issue (review-late.yml); any it posts before, you answer.
    if (pending.includes(bot)) pending.splice(pending.indexOf(bot), 1);
    lines.push(`BOT ${bot ?? "none"}: not needed, ${low}`);
  } else if (!bot) lines.push("BOT none: no review:coderabbit or review:greptile label, so no bot reviews this PR. Add one");
  else if (state === "success") lines.push(`BOT ${bot}: passed on the head`);
  else if (state !== "pending" && state !== "missing") lines.push(`BOT ${bot}: ${state} on the head`);
  else if (reviewed) {
    // The earlier review counts, so a review running on the head isn't waited for.
    if (pending.includes(bot)) pending.splice(pending.indexOf(bot), 1);
    lines.push(`BOT ${bot}: passed on ${earlier.sha.slice(0, 8)}; only tests and docs changed since`);
  } else if (gone) {
    lines.push(
      `BOT ${bot}: ${gone}. Don't wait: move the PR to CodeRabbit with ` +
        `gh pr edit ${pr.number} --remove-label review:greptile --add-label review:coderabbit && gh pr comment ${pr.number} --body '@coderabbitai review'`,
    );
  } else if (slow) {
    if (pending.includes(bot)) pending.splice(pending.indexOf(bot), 1);
    lines.push(`BOT ${bot}: no review ${slow} minutes after it was asked. Don't wait for it: merge on the rest of the gate and say so on the PR`);
  } else {
    if (!pending.includes(bot)) pending.push(bot);
    // Nothing clears a skip at the limit but someone asking again, so --watch stops for it until someone has.
    // Asked since the notice and since CodeRabbit skipped the head: an older request was for an earlier push.
    const skip = runs.find((r) => r.name === bot) ?? statuses.find((x) => x.context === bot);
    const since = Math.max(limitNotice(conversation), Date.parse(skip?.completed_at ?? skip?.updated_at ?? skip?.started_at ?? skip?.created_at) || -Infinity);
    const asked = limited && conversation.filter((c) => c.body.trim() === "@coderabbitai review").map((c) => Date.parse(c.created_at)).filter((t) => t > since);
    atLimit = limited && !asked.length;
    const code = earlier && paths(earlier).filter((f) => !TESTS_OR_DOCS.test(f));
    lines.push(
      `BOT ${bot}: ${
        atLimit
          ? "skipped the head at its review limit, so no review yet. Once the limit resets (its notice says when), comment @coderabbitai review"
          : limited
            ? `skipped the head at its review limit; a review was asked for at ${new Date(Math.max(...asked)).toISOString()}`
            : `${state} on the head`
      }` +
        (earlier
          ? `. Passed on ${earlier.sha.slice(0, 8)}; changed since: ${code.join(", ")}. If those changes are comments only, it counts as reviewed (SKILL.md)`
          : ""),
    );
  }
  if (pending.length) lines.push(`PENDING ${pending.join(", ")}`);

  const findings = [];
  // Inline threads: the root and every person's follow-up need your later reply, and the thread resolved.
  // A bot's follow-up (usually an acknowledgement) doesn't.
  const unresolved = new Map(threads.filter((t) => !t.isResolved).map((t) => [t.comments.nodes[0]?.databaseId, t.id]));
  for (const c of inline.filter((c) => !c.in_reply_to_id)) {
    const followUps = inline.filter((r) => r.in_reply_to_id === c.id);
    const answers = followUps.filter((r) => r.user.login === viewer).map((r) => r.created_at);
    const asks = [c, ...followUps.filter((r) => r.user.type !== "Bot")].filter((r) => r.user.login !== viewer);
    // Shows the latest comment still waiting for you: a follow-up's question, not the root you already answered.
    const ask = asks.findLast((a) => !answers.some((at) => at > since(a)));
    const thread = unresolved.get(c.id);
    if (ask || thread)
      findings.push({
        key: `${c.id}:${asks.map(since).join()}`,
        title: `${c.id} ${(ask ?? c).user.login} ${c.path}:${c.line ?? c.original_line}${ask ? ` · no reply${ask === c ? "" : ` to follow-up ${ask.id}`}` : ""}${thread ? ` · unresolved thread ${thread}` : ""}`,
        body: (ask ?? c).body,
      });
  }
  // Conversation comments and review bodies have no threads: answered by your later
  // conversation comment quoting their permalink.
  const mine = conversation.filter((c) => c.user.login === viewer);
  const bodies = [
    ...conversation.map((c) => ({ ...c, at: since(c), kind: "conversation" })),
    ...reviews.filter((r) => r.body).map((r) => ({ ...r, at: since({ ...r, created_at: r.submitted_at, updated_at: r.edited_at ?? r.submitted_at }), kind: "review" })),
  ];
  for (const c of bodies) {
    // Nothing to answer: chrome, or only markup (Greptile's approval is an HTML comment).
    if (c.user.login === viewer || isNoise(c) || !clean(c.body, true)) continue;
    if (mine.some((m) => m.created_at > c.at && links(m.body).includes(c.html_url))) continue;
    findings.push({ key: `${c.id}:${c.at}`, title: `${c.id} ${c.user.login} ${c.kind} · no reply quoting ${c.html_url}`, body: c.body, review: c.kind === "review" });
  }
  // A change request stands until that reviewer approves or it's dismissed.
  const latest = new Map();
  for (const r of reviews.filter((r) => ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)).sort((a, b) => a.submitted_at.localeCompare(b.submitted_at)))
    latest.set(r.user.login, r);
  for (const r of latest.values())
    if (r.state === "CHANGES_REQUESTED") findings.push({ key: `review ${r.id}`, title: `review ${r.id} ${r.user.login} requested changes`, body: r.body });
  for (const f of findings) lines.push("", `[${f.title}]`, `  ${clean(f.body, f.review)}`);

  const verdict = sync.length ? "out-of-sync" : failed.length ? "failures" : (!bot || gone) && !low ? "no-bot" : findings.length ? "open-comments" : pending.length ? "pending" : "green";
  lines.push(`VERDICT ${verdict}`);
  return { lines, verdict, keys: [...failed.map((f) => `${head} ${f}`), ...findings.map((f) => f.key)], pending: pending.length, atLimit };
}

/** --watch keeps waiting while something is pending and nothing new needs an answer. */
export function keepWaiting(result, seen) {
  // At its limit CodeRabbit needs asking again, but only stop for that once nothing else is running.
  return result.pending > 0 && !(result.atLimit && result.pending === 1) && !["out-of-sync", "no-bot"].includes(result.verdict) && result.keys.every((key) => seen.has(key));
}

const run = promisify(execFile);
const gh = async (...args) => JSON.parse((await run("gh", args, { encoding: "utf8", maxBuffer: 1 << 28 })).stdout);
const pages = (path) => gh("api", "--paginate", "--slurp", path);
const git = (...args) => {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};
const checksOn = async (repo, sha) => {
  const [runs, statuses] = await Promise.all([pages(`repos/${repo}/commits/${sha}/check-runs?per_page=100`), pages(`repos/${repo}/commits/${sha}/status?per_page=100`)]);
  return { runs: runs.flatMap((p) => p.check_runs), statuses: statuses.flatMap((p) => p.statuses) };
};
const THREADS = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $endCursor) {
      pageInfo { hasNextPage endCursor } nodes { id isResolved comments(first: 1) { nodes { databaseId } } } } } } }`;

const EDITS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviews(last: 100) { nodes { databaseId lastEditedAt } } } } }`;

async function observe(repo, viewer, number) {
  const pr = await gh("pr", "view", number, "--repo", repo, "--json", "number,state,headRefOid,headRefName,baseRefName,mergeable,labels");
  const head = pr.headRefOid;
  // Before the comments, never beside them: a bot posts its findings, then passes its check, so a passed check's findings are all in what's read after it.
  const { runs, statuses } = await checksOn(repo, head);
  const [owner, name] = repo.split("/");
  const variables = ["-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${pr.number}`];
  const [threads, inline, conversation, reviews] = await Promise.all([
    gh("api", "graphql", "--paginate", "--slurp", "-f", `query=${THREADS}`, ...variables).then((all) => all.flatMap((p) => p.data.repository.pullRequest.reviewThreads.nodes)),
    pages(`repos/${repo}/pulls/${pr.number}/comments?per_page=100`).then((all) => all.flat()),
    pages(`repos/${repo}/issues/${pr.number}/comments?per_page=100`).then((all) => all.flat()),
    // REST has no edit time for a review; GraphQL does.
    Promise.all([pages(`repos/${repo}/pulls/${pr.number}/reviews?per_page=100`), gh("api", "graphql", "-f", `query=${EDITS}`, ...variables)]).then(([all, edits]) => {
      const edited = new Map(edits.data.repository.pullRequest.reviews.nodes.map((r) => [r.databaseId, r.lastEditedAt]));
      return all.flat().map((r) => ({ ...r, edited_at: edited.get(r.id) ?? undefined }));
    }),
  ]);

  let earlier, files;
  const bot = BOTS[pr.labels.map((l) => l.name).find((n) => n in BOTS)];
  if (bot && !lowRisk(statuses, pr) && ["pending", "missing", "limited"].includes(reviewState(bot, head, runs, statuses, conversation, reviews))) {
    files = (await pages(`repos/${repo}/pulls/${pr.number}/files?per_page=100`)).flat();
    const shas = (await pages(`repos/${repo}/pulls/${pr.number}/commits?per_page=100`)).flat().map((c) => c.sha).reverse();
    // One commit at a time, newest first: reading them all at once would spend GitHub's hourly limit on commits not needed.
    for (const sha of shas.slice(1)) {
      const c = await checksOn(repo, sha);
      if (reviewState(bot, sha, c.runs, c.statuses, conversation, reviews) !== "success") continue;
      earlier = { sha, files: (await gh("api", `repos/${repo}/compare/${sha}...${head}`)).files };
      break;
    }
  }
  const local = git("branch", "--show-current") === pr.headRefName ? { sha: git("rev-parse", "HEAD"), upstream: git("rev-parse", "@{upstream}") } : undefined;
  // A verdict describes one commit: if the head moved while reading, it's stale.
  const headMoved = (await gh("pr", "view", number, "--repo", repo, "--json", "headRefOid")).headRefOid !== head;
  return digest({ pr, viewer, local, headMoved, runs, statuses, threads, inline, conversation, reviews, earlier, files, now: Date.now() });
}

async function main(args) {
  const watch = args.includes("--watch");
  const named = args.find((a) => !a.startsWith("--"));
  const [repo, viewer, number] = await Promise.all([
    gh("repo", "view", "--json", "nameWithOwner").then((r) => r.nameWithOwner),
    gh("api", "graphql", "-f", "query={ viewer { login } }").then((r) => r.data.viewer.login),
    named ?? gh("pr", "view", "--json", "number").then((r) => String(r.number)),
  ]);
  let result = await observe(repo, viewer, number);
  const seen = new Set(result.keys);
  const deadline = Date.now() + Number(process.env.PR_DIGEST_DEADLINE ?? 7200) * 1000;
  while (watch && keepWaiting(result, seen) && Date.now() < deadline) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.PR_DIGEST_POLL ?? 30) * 1000);
    result = await observe(repo, viewer, number);
  }
  console.log(result.lines.join("\n"));
  return EXIT[result.verdict] ?? 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    // A failed read must never look like a clean PR.
    console.error(`pr-digest: ${error.message}`);
    process.exitCode = 1;
  }
}
