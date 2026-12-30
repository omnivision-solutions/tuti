import { describe, expect, it } from "vitest";
import { completed, failedTests, flakes, hasTitle, ours, record, table, toRead } from "./flaky-tests.mjs";

const TEST = ["e2e/inbox.spec.ts", "a reply is sent"];
const job = (id: number, conclusion: string, attempt = 1, tests = [TEST]) => ({ id, name: "E2E tests (3/10)", attempt, at: `2026-12-09T10:00:${id % 60}Z`, conclusion, ...(conclusion === "failure" && { tests }) });
const run = (id: number, conclusion: string | null, jobs: ReturnType<typeof job>[] = [], more = {}) => ({ id, sha: `sha${id}`, branch: "main", at: `2026-12-0${id}T10:00:00Z`, conclusion, jobs, ...more });

describe("flaky tests", () => {
  it("reads the failed tests from Playwright's and Vitest's logs, each once, colours and times off", () => {
    const log = [
      "2026-12-24T01:02:03.0000000Z \x1b[31m  1) [chromium] › e2e/inbox.spec.ts:12:1 › a reply is sent ─────\x1b[39m",
      "2026-12-24T01:02:03.0000000Z   1) [chromium] › e2e/inbox.spec.ts:12:1 › a reply is sent ─────",
      "2026-12-24T01:02:03.0000000Z  \x1b[41m FAIL \x1b[49m |db| apps/web/src/server/a.db.test.ts > group > keeps the order",
      "2026-12-24T01:02:03.0000000Z   ✓  2 [chromium] › e2e/inbox.spec.ts:40:1 › another (2s)",
    ].join("\n");
    expect(failedTests(log)).toEqual([TEST, ["apps/web/src/server/a.db.test.ts", "group > keeps the order"]]);
  });

  it("reads the mobile app's failed tests from Jest's log, under their file", () => {
    const log = [" FAIL  __tests__/inbox-test.tsx (5.2 s)", "  ● the inbox › opens a row", "    expect(received).toBe(expected)", " PASS  __tests__/about-test.tsx", " FAIL  __tests__/snooze-test.tsx", "  ● Test suite failed to run", "  ● snoozing › asks when"].join("\n");
    expect(failedTests(log)).toEqual([["apps/mobile/__tests__/inbox-test.tsx", "the inbox › opens a row"], ["apps/mobile/__tests__/snooze-test.tsx", "snoozing › asks when"]]);
  });

  it("counts a failure its own commit passes later, in a rerun or another run, even on a pull request", () => {
    const rerun = run(1, "success", [job(10, "failure"), job(11, "success", 2)], { branch: "" });
    const again = [run(2, "failure", [job(20, "failure")], { branch: "" }), run(3, "success", [], { branch: "", sha: "sha2" })];
    // Dated by the job, which a rerun starts later than its run.
    expect(flakes([rerun, ...again]).map(({ job, at, proven }) => [job, at, proven])).toEqual([[10, "2026-12-09T10:00:10Z", true], [20, "2026-12-09T10:00:20Z", true]]);
    // One that passed before proves nothing: the nightly fails it when a browser or the date changed.
    expect(flakes([run(1, "success"), run(2, "failure", [job(20, "failure")], { sha: "sha1" })])).toEqual([]);
  });

  it("counts a one-off on main, not a break that lasts, a failure whose next run isn't in, or one only a pull request saw", () => {
    const failure = (id: number, more = {}) => run(id, "failure", [job(id * 10, "failure")], more);
    expect(flakes([run(1, "success"), failure(2), run(3, "success")]).map(({ job, proven }) => [job, proven])).toEqual([[20, false]]);
    expect(flakes([run(1, "success"), failure(2), failure(3), run(4, "success")])).toEqual([]);
    expect(flakes([run(1, "success"), failure(2)])).toEqual([]);
    expect(flakes([run(1, "success"), failure(2, { branch: "" }), run(3, "success")])).toEqual([]);
  });

  it("takes a main run that skipped a suite as no pass of its tests, yet reads the unit tests it ran", () => {
    // A skipped matrix is one job, its name not filled in.
    const skipping = (id: number, unit: ReturnType<typeof job>) => run(id, unit.conclusion, [{ ...job(id * 10, "skipped"), name: "E2E tests (${{ matrix.shard }}/10)" }, { ...unit, name: "Unit tests" }]);
    const failure = run(2, "failure", [job(20, "failure")]);
    expect(flakes([run(1, "success"), failure, skipping(3, job(31, "success"))])).toEqual([]);
    expect(flakes([run(1, "success"), failure, skipping(3, job(31, "success")), run(4, "success")]).map((flake) => flake.job)).toEqual([20]);
    const unit = skipping(2, job(21, "failure", 1, [["a.test.ts", "adds"]]));
    expect(flakes([run(1, "success"), unit, skipping(3, job(31, "success"))]).map((flake) => flake.job)).toEqual([21]);
    expect([completed([failure], "2026-12-02"), completed([unit], "2026-12-02"), completed([run(2, "cancelled")], "2026-12-02")]).toEqual([1, 0, 0]);
  });

  it("looks past a main run that may not have run the test: its shard died before any, was cancelled, or failed another", () => {
    const failure = (id: number) => run(id, "failure", [job(id * 10, "failure")]);
    for (const dead of [job(30, "failure", 1, []), job(30, "cancelled"), job(30, "failure", 1, [[TEST[0]!, "another"]])]) {
      const died = run(3, "failure", [dead]);
      // This test's flakes; the other one, failing once, may be a flake of its own.
      const counted = (...runs: ReturnType<typeof run>[]) => flakes(runs).filter((flake) => flake.title === TEST[1]).map((flake) => flake.job);
      expect(counted(run(1, "success"), failure(2), died)).toEqual([]);
      expect(counted(run(1, "success"), failure(2), died, failure(4), run(5, "success"))).toEqual([]);
      expect(counted(run(1, "success"), failure(2), died, run(4, "success"))).toEqual([20]);
    }
    // Stopped by hand once it was red: it did fail the test again.
    expect(flakes([run(1, "success"), failure(2), run(3, "cancelled", [job(30, "failure")]), run(4, "success")])).toEqual([]);
    // One still going may fail it yet: left for another day.
    expect(flakes([run(1, "success"), failure(2), run(3, null), run(4, "success")])).toEqual([]);
    // A shard run again counts as it last ended (the run failed for another job, such as Lint).
    const rerun = (...jobs: ReturnType<typeof job>[]) => flakes([run(1, "success"), failure(2), run(3, "failure", jobs)]).filter((flake) => flake.title === TEST[1]).map((flake) => flake.job);
    expect(rerun(job(30, "failure", 1, [[TEST[0]!, "another"]]), job(31, "success", 2))).toEqual([20]);
    expect(rerun(job(30, "success"), job(31, "failure", 2, []))).toEqual([]);
    // Another suite's failure says nothing against this one's shards, which passed.
    const elsewhere = run(3, "failure", [job(30, "success"), { ...job(31, "failure"), name: "Unit tests", tests: [["a.test.ts", "adds"]] }]);
    expect(flakes([run(1, "success"), failure(2), elsewhere]).map((flake) => flake.job)).toEqual([20]);
  });

  it("takes only this repository's runs: no fork's, nor a deleted fork's", () => {
    const from = (id: number, name: string | null) => ({ id, head_repository: name && { full_name: name } });
    expect(ours([from(1, "o/r"), from(2, "fork/r"), from(3, null)], "o/r").map((run: { id: number }) => run.id)).toEqual([1]);
  });

  it("finds a printed title in its source, in a group, quoted or with values filled in; not one that's gone", () => {
    const source = ["test(`a link expires after ${MINUTES} minutes`, async () => {});", 'test("the team\'s \\"Saved\\" note shows", () => {});', 'it.each(rows)("$name keeps its %s order", () => {});'].join("\n");
    const found = ["a link expires after 15 minutes", 'group > the team\'s "Saved" note shows', "Posts keeps its first order", "a link expires", "the team's note shows"].map((title) => hasTitle(source, title));
    expect(found).toEqual([true, true, true, false, false]);
    // Short, or nothing but the value.
    expect([hasTitle('it("rejects", () => {});', "PKCE > rejects"), hasTitle('test.each(pages)("%s", async () => {});', "signed out > a/page.tsx"), hasTitle('x("${a}")', "gone")]).toEqual([true, true, false]);
  });

  it("isn't a one-off when its commit fails it again on a rerun, or while a rerun may still come", () => {
    const twice = run(2, "failure", [job(20, "failure"), job(21, "failure", 2)]);
    expect(flakes([run(1, "success"), twice, run(3, "success")])).toEqual([]);
    const once = [run(1, "success"), run(2, "failure", [job(20, "failure")]), run(3, "success")];
    expect([flakes(once, "2026-12-02T09:00:00Z").length, flakes(once, "2026-12-02T11:00:00Z").length]).toEqual([0, 1]);
  });

  it("reads the jobs of every push to main, of reruns, and of a commit that passed later; no other pull request's", () => {
    const listed = (id: number, conclusion: string | null, more = {}) => ({ id, event: "pull_request", head_branch: "a", head_sha: `sha${id}`, run_attempt: 1, conclusion, created_at: `2026-12-0${id}T10:00:00Z`, ...more });
    const all = [listed(1, "failure"), listed(2, "failure", { event: "push", head_branch: "main" }), listed(3, "success", { run_attempt: 2 }), listed(4, "cancelled"), listed(5, "success", { head_sha: "sha4" }), listed(6, null, { run_attempt: 2 }), listed(7, "failure", { head_sha: "sha5" }), listed(8, "failure", { head_branch: "main" }), listed(9, "success", { event: "push", head_branch: "main" })];
    expect(all.filter((one) => toRead(one, all)).map((one) => one.id)).toEqual([2, 3, 4, 9]);
  });

  it("leaves out a job where more than ten tests failed together", () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) => [TEST[0]!, `test ${i}`]);
    const jobs = (count: number) => [run(1, "success", [job(10, "failure", 1, many(count)), job(11, "success", 2)])];
    expect([flakes(jobs(10)).length, flakes(jobs(11)).length]).toEqual([10, 0]);
  });

  it("records a job's flake once, however often its days are read, and takes a later proof", () => {
    const seen = { file: TEST[0]!, title: TEST[1]!, at: "2026-12-02T10:00:00Z", run: 2, job: 20 };
    const ledger = record({ runs: {}, tests: [] }, [{ ...seen, proven: false }]);
    expect(record(ledger, [{ ...seen, proven: true }]).tests).toEqual([{ file: TEST[0], title: TEST[1], events: [{ at: seen.at, run: 2, job: 20, proven: true }] }]);
  });

  it("lists the last 30 days' flakes, then the quiet ones, with the runs since; a renamed test only in the count; no title makes a link", () => {
    const flaked = (title: string, ...days: string[]) => ({ file: "e2e/inbox.spec.ts", title, events: days.map((day, i) => ({ at: `${day}T10:00:00Z`, run: i + 1, job: i + 1, proven: i === 0 })) });
    const ledger = {
      runs: { "2026-10-01": 5, "2026-12-01": 10, "2026-12-02": 3, "2026-12-03": 4 },
      tests: [flaked("quiet", "2026-10-01"), flaked("once", "2026-12-03"), flaked("a [link](https://example.com) `x` | y", "2026-10-01", "2026-12-01", "2026-12-02"), flaked("renamed", "2026-12-02")],
    };
    const text = table(ledger, Date.parse("2026-12-20T00:00:00Z"), (test: { title: string }) => test.title !== "renamed", "o/r");
    const link = (day: string, run: number) => `[${day}](https://github.com/o/r/actions/runs/${run})`;
    expect(text.split("\n").filter((line: string) => /^(## |\| `|Not listed)/.test(line))).toEqual([
      "## Flaked in the last 30 days",
      `| \`e2e/inbox.spec.ts\`<br>\`a [link](https://example.com) 'x' \\| y\` | 2 | 3 | 1 | ${link("2026-12-02", 3)} | 4 |`,
      `| \`e2e/inbox.spec.ts\`<br>\`once\` | 1 | 1 | 1 | ${link("2026-12-03", 1)} | 0 |`,
      "## Quiet for 30 days",
      `| \`e2e/inbox.spec.ts\`<br>\`quiet\` | 0 | 1 | 1 | ${link("2026-10-01", 1)} | 17 |`,
      "Not listed: 1 tests since renamed or removed (in flaky.json).",
    ]);
  });
});
