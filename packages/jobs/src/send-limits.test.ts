import { log } from "@tuti/shared";
import { configFile } from "@tuti/testkit";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, expect, test, vi } from "vitest";

import { changelogWindows as withAccount } from "./send-limits";

const second = { ms: 1000, rolling: true };
const day = { ms: 24 * 60 * 60_000, rolling: true };
// The windows alone: the provider's account they carry is the next test's.
const changelogWindows = async (now: number) => (await withAccount(now)).map(({ account: _, ...window }) => window);
const ses = await startSesFake();
const postShiba = await startPostShibaFake();
afterAll(() => Promise.all([ses.close(), postShiba.close()]));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  ses.sendingEnabled = true;
  ses.failing.clear();
});

test("SES's limits are read from its API again every few minutes: before any reading the config section's, else the defaults, and a failed read keeps the last good one", async () => {
  Object.entries(ses.env).forEach(([name, value]) => vi.stubEnv(name, value));
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { ses: { perDay: 1000, otherMailShare: 0 } } }));
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  let clock = 0;
  ses.failing.add("/v2/email/account");
  // No reading yet: the section's day, and the default rate where it sets none. Paced, and mail still goes.
  expect(await changelogWindows(clock)).toEqual([{ max: 10, ...second }, { max: 1000, ...day }]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("couldn't read ses's sending limits, using the config file's"));
  ses.failing.clear();
  // Read: SES's own, and the section's lower day beside them.
  clock += 5 * 60_000;
  expect(await changelogWindows(clock)).toEqual([{ max: 14, ...second }, { max: 50000, ...day }, { max: 1000, ...day }]);
  // Not again within the few minutes.
  ses.quota = { MaxSendRate: 20, Max24HourSend: 80000 };
  clock += 60_000;
  expect((await changelogWindows(clock))[0]).toEqual({ max: 14, ...second });
  // A failed read keeps the last good one.
  ses.failing.add("/v2/email/account");
  clock += 5 * 60_000;
  expect((await changelogWindows(clock))[0]).toEqual({ max: 14, ...second });
  expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("keeping its last reading"));
  ses.failing.clear();
  clock += 5 * 60_000;
  expect(await changelogWindows(clock)).toEqual([{ max: 20, ...second }, { max: 80000, ...day }, { max: 1000, ...day }]);
  // Less the share left for other mail; a rate under one a second, one email in as many seconds, and less the share
  // one in as many more.
  ses.quota = { MaxSendRate: 0.5, Max24HourSend: 200 };
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { ses: { otherMailShare: 0.5 } } }));
  clock += 5 * 60_000;
  expect(await changelogWindows(clock)).toEqual([{ max: 1, ms: 4000, rolling: true }, { max: 100, ...day }]);
  // An account whose sending is paused reports a day of 0: a window with no room, not one stretched without end.
  ses.quota = { MaxSendRate: 14, Max24HourSend: 0 };
  clock += 5 * 60_000;
  expect((await changelogWindows(clock)).find((w) => w.ms === day.ms)).toEqual({ max: 0, ...day });
  // Sending switched off for the account, its quota kept: no room either.
  ses.quota = { MaxSendRate: 14, Max24HourSend: 50000 };
  ses.sendingEnabled = false;
  clock += 5 * 60_000;
  expect((await changelogWindows(clock)).find((w) => w.ms === day.ms)).toEqual({ max: 0, ...day });
});

test("PostShiba's limits are its cluster's (the clock's hour and rolling 24 hours) and its API's sends a minute, its config section only lowering them", async () => {
  Object.entries(postShiba.env).forEach(([name, value]) => vi.stubEnv(name, value));
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { perDay: 20000, otherMailShare: 0 } } }));
  postShiba.cluster = { emails_per_hour: 4000, emails_per_day: 24000 };
  const hour = { ms: 60 * 60_000, rolling: false };
  expect(await changelogWindows(0)).toEqual([{ max: 300, ms: 60_000, rolling: true, requests: true }, { max: 4000, ...hour }, { max: 24000, ...day }, { max: 20000, ...day }]);
  // A boost raises the cluster's: read again after a few minutes, less the share left for other mail.
  postShiba.cluster = { emails_per_hour: 8000, emails_per_day: 48000 };
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { postshiba: { otherMailShare: 0.5 } } }));
  expect(await changelogWindows(5 * 60_000)).toEqual([{ max: 150, ms: 60_000, rolling: true, requests: true }, { max: 4000, ...hour }, { max: 24000, ...day }]);
});

test("plain SMTP: its section's limits, else the defaults, less the share; the old changelog keys are changelog emails' limits until the section is set", async () => {
  // Whatever this machine has set: no provider, and a config without email limits.
  ["PROJECT_EMAIL_PROVIDERS", "PROJECT_EMAIL_SENDER", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "SES_REGION", "SES_CONFIGURATION_SET"].forEach((name) => vi.stubEnv(name, ""));
  vi.stubEnv("TUTI_CONFIG", configFile({}));
  expect(await changelogWindows(0)).toEqual([{ max: 9, ...second }, { max: 36000, ...day }]);
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 4, perHour: 1000, otherMailShare: 0 } } }));
  expect(await changelogWindows(0)).toEqual([{ max: 4, ...second }, { max: 1000, ms: 60 * 60_000, rolling: true }, { max: 40000, ...day }]);
  // A limit of one keeps the share by waiting longer.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1 } } }));
  expect((await changelogWindows(0))[0]).toEqual({ max: 1, ms: 1112, rolling: true });
  // In place of the defaults, lower or higher.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerSecond: 4, changelogPerDay: 100 } }));
  expect(await changelogWindows(0)).toEqual([{ max: 4, ...second }, { max: 100, ...day }]);
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerSecond: 20, changelogPerDay: 100000 } }));
  expect(await changelogWindows(0)).toEqual([{ max: 20, ...second }, { max: 100000, ...day }]);
  // 0: no daily cap, the default one cleared too.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerDay: 0 } }));
  expect(await changelogWindows(0)).toEqual([{ max: 9, ...second }]);
  // Once the section is set they give way to it.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { changelogPerSecond: 4, changelogPerDay: 0, smtp: { perDay: 500 } } }));
  expect(await changelogWindows(0)).toEqual([{ max: 9, ...second }, { max: 450, ...day }]);
});

test("SES's account (STS) is read with its limits, and its own count with them: a failed read of either is logged; STS failing keeps the account read before, and before any read it's none", async () => {
  vi.resetModules();
  const { changelogWindows: fresh } = await import("./send-limits");
  Object.entries(ses.env).forEach(([name, value]) => vi.stubEnv(name, value));
  vi.stubEnv("TUTI_CONFIG", configFile({}));
  // The fresh module's own log.
  const warn = vi.spyOn((await import("@tuti/shared")).log, "warn").mockImplementation(() => {});
  ses.sentLast24Hours = 123;
  const account = async (now: number) => (await fresh(now)).map((window) => window.account);
  expect(await account(0)).toEqual([0, 0].map(() => ({ key: "ses/000000000000/us-east-1", read: { at: 0, sent: 123 } })));
  // Its limits unread: the account alone.
  ses.failing.add("/v2/email/account");
  expect((await account(5 * 60_000))[0]).toEqual({ key: "ses/000000000000/us-east-1", read: { at: 5 * 60_000, sent: null } });
  // STS failing: the account read before stands (its keys can't change while the process runs), with this read.
  ses.failing.clear();
  ses.failing.add("/sts/");
  expect((await account(10 * 60_000))[0]).toEqual({ key: "ses/000000000000/us-east-1", read: { at: 10 * 60_000, sent: 123 } });
  expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("couldn't read ses's account"));
  // Never read (STS failing from the start): none, and no read to store.
  vi.resetModules();
  const { changelogWindows: unread } = await import("./send-limits");
  expect((await unread(0))[0]?.account).toEqual({ key: null, read: null });
  // Another account's keys.
  ses.failing.clear();
  ses.account = "111111111111";
  expect((await account(15 * 60_000))[0]?.key).toBe("ses/111111111111/us-east-1");
  ses.account = "000000000000";
  ses.sentLast24Hours = 0;
});

test("two runs starting together, before any reading, both wait for SES's: neither paces by the defaults meanwhile", async () => {
  vi.resetModules();
  const { changelogWindows: fresh } = await import("./send-limits");
  Object.entries(ses.env).forEach(([name, value]) => vi.stubEnv(name, value));
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { ses: { otherMailShare: 0 } } }));
  ses.quota = { MaxSendRate: 1, Max24HourSend: 200 };
  const [first, second] = (await Promise.all([fresh(0), fresh(0)])).map((windows) => windows.map(({ account: _, ...window }) => window));
  expect(first).toEqual([{ max: 1, ms: 1000, rolling: true }, { max: 200, ...day }]);
  expect(second).toEqual(first);
});
