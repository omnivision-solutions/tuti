import { describe, expect, it } from "vitest";
import { failedTests, flakes, record, table } from "./flaky-tests.mjs";

const TEST = ["e2e/inbox.spec.ts", "a reply is sent"];
const job = (id: number, conclusion: string, attempt = 1, tests = [TEST]) => ({ id, name: "E2E tests (3/10)", attempt, conclusion, ...(conclusion === "failure" && { tests }) });
const run = (id: number, conclusion: string, jobs: ReturnType<typeof job>[] = [], more = {}) => ({ id, sha: `sha${id}`, branch: "main", at: `2026-12-0${id}T10:00:00Z`, conclusion, jobs, ...more });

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

  it("counts a failure its own commit passes later, in a rerun or another run, even on a pull request", () => {
    const rerun = run(1, "success", [job(10, "failure"), job(11, "success", 2)], { branch: "" });
    const again = [run(2, "failure", [job(20, "failure")], { branch: "" }), run(3, "success", [], { branch: "", sha: "sha2" })];
    expect(flakes([rerun, ...again]).map(({ job, proven }) => [job, proven])).toEqual([[10, true], [20, true]]);
  });

  it("counts a one-off on main, not a break that lasts, a failure whose next run isn't in, or one only a pull request saw", () => {
    const failure = (id: number, more = {}) => run(id, "failure", [job(id * 10, "failure")], more);
    expect(flakes([run(1, "success"), failure(2), run(3, "success")]).map(({ job, proven }) => [job, proven])).toEqual([[20, false]]);
    expect(flakes([run(1, "success"), failure(2), failure(3), run(4, "success")])).toEqual([]);
    expect(flakes([run(1, "success"), failure(2)])).toEqual([]);
    expect(flakes([run(1, "success"), failure(2, { branch: "" }), run(3, "success")])).toEqual([]);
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
