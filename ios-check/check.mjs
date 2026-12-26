// Walks the app through what an iPhone should show; screenshots and what the probe logged go to out/. node check.mjs <udid> <app.app>
import { execFileSync, spawn } from "node:child_process"; import { mkdirSync, writeFileSync } from "node:fs";
const [udid, app] = process.argv.slice(2); const ID = "so.tuti.kept"; mkdirSync("out", { recursive: true }); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sim = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8", timeout: 120_000 });
const ad = (...a) => { try { return execFileSync("agent-device", [...a, "--platform", "ios", "--udid", udid], { encoding: "utf8", timeout: 420_000, stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { const s = `${e.stdout ?? ""}${e.stderr ?? e.message}`; console.log(`   ! ${a.join(" ")}: ${s.split("\n").slice(0, 2).join(" ").slice(0, 300)}`); return s; } };
const ctl = (o) => fetch("http://localhost:7801/ctl", { method: "POST", body: JSON.stringify(o) }); const theyWrite = (...n) => fetch(`http://localhost:7801/msg?n=${n}`);
const log = async (from = 0) => (await (await fetch("http://localhost:7801/log")).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.t >= from).sort((a, b) => a.t - b.t);
const openConversation = (n) => ad("find", `(#${n})`);
let shots = 0; const shot = (name) => sim("io", udid, "screenshot", `out/${String(++shots).padStart(2, "0")}-${name}.png`);
const until = async (from, f, ms = 40_000) => { const end = Date.now() + ms; for (;;) { const hit = (await log(from)).find(f); if (hit || Date.now() > end) return hit; await wait(150); } };
const kill = () => { try { sim("terminate", udid, ID); } catch {} }; const launch = () => { const t = Date.now(); sim("launch", udid, ID); return t; };
const fresh = (what, more = () => true) => (l) => l.what === what && l.copy === false && l.rows > 0 && !l.note && more(l);
const say = (name, o) => console.log(`${name}: ${typeof o === "string" ? o : JSON.stringify(o)}`);
const show = async (from, what) => (await log(from)).filter((l) => l.who === "app" && l.what.endsWith(what)).forEach((l) => { const { who, t, what: w, ...rest } = l; console.log(`     ${String(t - from).padStart(6)} ${w} ${JSON.stringify(rest).slice(0, 230)}`); });
const at = async (from, k, before = Infinity) => (await log(from)).filter((l) => l.what === `at-${k}` && l.t < before).at(-1)?.at;
const video = (name) => { const p = spawn("xcrun", ["simctl", "io", udid, "recordVideo", "--codec", "h264", "--force", `out/${name}.mp4`], { stdio: "ignore" }); return async () => { p.kill("SIGINT"); await new Promise((r) => p.on("exit", r)); }; };
const step = async (name, f) => { console.log(`\n## ${name}`); try { await f(); } catch (e) { console.log(`   FAILED ${e.stack?.slice(0, 500)}`); try { shot("failed"); } catch {} } await ctl({ delay: 0, hold: false, hang: false, fail: false, down: false }); };
/** The app opened and settled with the server as it is, then closed: what it kept. */
const keepAll = async (then) => { kill(); const t = launch(); await until(t, fresh("inbox")); await wait(700); if (then) await then(); kill(); await wait(400); };
/** Did the row on screen stay where it was as the server's answer landed? */
const place = async (t, k, landed) => { if (!landed) return say("   place", "the server's answer never showed"); const b = (await at(t, k, landed.t))?.[0]; await wait(900); const now = (await log(t)).filter((l) => l.what === `at-${k}` && l.t >= landed.t); const after = now.at(-1)?.at ?? [b]; say("   place", { before: b, after: after.find(([id]) => id === b?.[0]) ?? after, moves: now.map((l) => l.at[0]) }); };

const only = process.env.ONLY?.split(",").filter(Boolean); const on = (k) => !only?.length || only.includes(k);
sim("install", udid, app);
await step("1 fresh sign-in, no project chosen", async () => {
  const t = Date.now(); say("opened", ad("open", ID, "--relaunch").split("\n").slice(0, 12).join(" | ").slice(0, 600)); shot("signed-out");
  const tree = () => ad("snapshot", "-i"); const field = (name) => tree().split("\n").find((l) => l.includes(`"${name}"`) && l.includes("[editable]"))?.match(/@e\d+/)?.[0];
  for (let i = 0; i < 4 && !field("Server address"); i++) { ad("press", 'role=button label="Self-hosted server"'); await wait(1500); }
  ad("fill", field("Server address"), "http://localhost:7800"); ad("fill", field("Email"), "e2e-olive@example.com"); shot("filled"); ad("keyboard", "enter"); await wait(800); ad("type", "made-up-password"); shot("password"); ad("keyboard", "enter"); if (!(await until(t, fresh("inbox"), 6000))) { ad("press", field("Sign in") ?? 'text="Sign in to Tuti"'); await wait(800); const f = field("Password"); if (f) ad("fill", f, "made-up-password"); ad("keyboard", "enter"); await wait(800); ad("press", 'role=button label="Sign in"'); }
  if (!(await until(t, fresh("inbox")))) { shot("not-in"); say("tree", tree()); writeFileSync("out/log.jsonl", (await log()).map((l) => JSON.stringify(l)).join("\n")); process.exit(1); } say("in", "yes"); await wait(1500); shot("signed-in"); ad("alert", "dismiss"); await wait(500); shot("inbox"); await show(t, "inbox");
});
if (on("2")) await step("2 cold starts with a copy", async () => {
  await keepAll(); const ms = [], stop = video("launch"); await wait(1500); await ctl({ delay: 1500 });
  for (let i = 0; i < 6; i++) { const t = launch(); if (i === 0) { await wait(900); shot("launch-copy"); } const d = await until(t, (l) => l.what === "drawn inbox"); const f = await until(t, fresh("inbox")); if (i) ms.push([d?.t - t, f?.t - t]); if (i === 5) await show(t, "inbox"); await wait(500); kill(); await wait(600); }
  await stop(); say("ms to the first rows, to the server's", ms);
});
const withNew = async (name, gesture, nums) => { await keepAll(); await theyWrite(...nums); await ctl({ hold: "all" }); const stop = video(name); await wait(1200); const t = launch(); await until(t, (l) => l.what === "drawn inbox"); await wait(500); const g = Date.now(); await gesture(); await wait(700); shot(`${name}-copy`); say("   gesture took", Date.now() - g); await ctl({ hold: false }); const landed = await until(t, fresh("inbox")); await place(t, "row", landed); shot(`${name}-server`); await wait(600); await stop(); await show(t, "inbox"); };
if (on("3")) {
  await step("3a the copy scrolled, three new above", () => withNew("scrolled", () => ad("scroll", "down", "0.4", "--no-post-gesture-stabilization"), [40, 41, 42]));
  await step("3b not touched", () => withNew("untouched", () => {}, [43, 44]));
  await step("3c pulled to refresh", () => withNew("pulled", () => ad("scroll", "refresh"), [45, 46]));
  await step("3d scrolled, and back to the start", () => withNew("back", () => { ad("scroll", "down", "0.3", "--no-post-gesture-stabilization"); ad("scroll", "up", "0.8", "--no-post-gesture-stabilization"); }, [47, 48]));
}
if (on("4")) await step("4 turned: another view's copy, nudged at its start, then scrolled", async () => {
  kill(); let t = launch(); await until(t, fresh("inbox")); ad("open", ID); ad("scroll", "down", "0.3"); ad("scroll", "top"); const chip = (name) => ad("press", `label="${ad("snapshot", "-i").match(new RegExp(`"(${name}, [^"]*)"`))?.[1] ?? name}"`);
  t = Date.now(); chip("Mine"); await until(t, fresh("inbox")); t = Date.now(); chip("Needs reply"); await until(t, fresh("inbox")); await wait(500);
  ad("orientation", "landscape-left"); await wait(1500); shot("turned");
  await ctl({ hang: true }); await theyWrite(51, 53); await ctl({ hang: false, hold: "all" }); t = Date.now(); chip("Mine"); await wait(300); ad("gesture", "pan", "400", "300", "0", "-12"); await wait(500); shot("turned-copy"); await ctl({ hold: false }); let landed = await until(t, fresh("inbox")); await place(t, "row", landed); shot("turned-server"); await show(t, "inbox");
  await ctl({ delay: 0 }); ad("orientation", "portrait"); await wait(1000);
});
const conversation = async (name, gesture) => { await keepAll(async () => { const t = Date.now(); openConversation(5); await until(t, fresh("conversation")); await wait(800); }); const t0 = launch(); await until(t0, fresh("inbox")); await ctl({ hang: true }); await theyWrite(5, 5); await ctl({ hang: false, hold: "all" }); const stop = video(name); await wait(1200); const t = Date.now(); openConversation(5); await until(t, (l) => l.what === "conversation" && l.rows > 0); await wait(700); const g = Date.now(); await gesture(); await wait(600); shot(`${name}-copy`); say("   gesture took", Date.now() - g); await ctl({ hold: false }); const landed = await until(t, fresh("conversation")); await place(t, "msg", landed); shot(`${name}-server`); await wait(500); await stop(); await show(t, "conversation"); };
if (on("5")) {
  await step("5a a conversation's copy, scrolled up", () => conversation("conv-scrolled", () => ad("scroll", "up", "0.4", "--no-post-gesture-stabilization")));
  await step("5b not touched", () => conversation("conv-untouched", () => {}));
  await step("5c up, and back to the newest", () => conversation("conv-back", () => { ad("scroll", "up", "0.3", "--no-post-gesture-stabilization"); ad("scroll", "down", "0.8", "--no-post-gesture-stabilization"); }));
}
if (on("6")) await step("6 a reply typed over the copy, then sent", async () => {
  await keepAll(async () => { const t = Date.now(); openConversation(7); await until(t, fresh("conversation")); await wait(800); }); const t0 = launch(); await until(t0, fresh("inbox")); await ctl({ hold: "all" }); const stop = video("reply"); const t = Date.now(); openConversation(7); await until(t, (l) => l.what === "conversation" && l.rows > 0); await wait(600);
  const field = ad("snapshot", "-i").split("\n").find((l) => l.includes("[editable]")); say("field", field ?? "none"); ad("fill", field?.match(/@e\d+/)?.[0] ?? 'label="Reply"', "A fix is on its way."); say("keyboard", ad("keyboard", "status").split("\n").slice(0, 3).join(" | ")); shot("typed-over-copy"); await ctl({ hold: false });
  await until(t, fresh("conversation")); await wait(600); say("keyboard after", ad("keyboard", "status").split("\n").slice(0, 3).join(" | ")); shot("typed-server");
  await ctl({ hold: "all" }); const s = Date.now(); ad("press", 'role=button label="Send"'); await until(s, (l) => l.what === "conversation" && l.sending === 1); shot("sending"); await ctl({ hold: "reads" }); await until(s, (l) => l.what === "conversation" && l.sending === 0 && l.canSend === false && l.total > l.rows); shot("sent-before-load"); await ctl({ hold: false }); await until(s, (l) => l.what === "conversation" && l.total === l.rows && l.last?.startsWith("A fix")); await wait(500); shot("sent-after-load"); await stop(); await show(t, "conversation");
});
if (on("7")) {
  await step("7a a silent server: Offline at 15 s, and back", async () => { await keepAll(); await ctl({ hang: true }); const t = launch(); await wait(1500); shot("silent-copy"); const n = await until(t, (l) => l.what === "inbox" && l.note); say("note after ms", n && n.t - t); await wait(400); shot("silent-offline"); await ctl({ hang: false }); const u = Date.now(); const b = await until(u, fresh("inbox")); say("back after ms", b && b.t - u); });
  await step("7b no connection, and back", async () => { await keepAll(); await ctl({ down: true }); const t = launch(); const n = await until(t, (l) => l.what === "inbox" && l.note); say("note after ms", n && n.t - t); await wait(500); shot("down"); await ctl({ down: false }); const u = Date.now(); const b = await until(u, fresh("inbox")); say("back after ms", b && b.t - u); await show(t, "inbox"); });
  await step("7c a server answering 502, and back", async () => { await keepAll(); await ctl({ fail: true }); const t = launch(); await until(t, (l) => l.what === "inbox" && l.error); await wait(500); shot("failed-copy"); await ctl({ fail: false }); const u = Date.now(); const b = await until(u, fresh("inbox")); say("back after ms", b && b.t - u); });
}
if (on("8")) await step("8 one live change: the rows drawn again", async () => { kill(); const t0 = launch(); await until(t0, fresh("inbox")); await wait(1500); const t = Date.now(); for (const n of [20, 21, 22]) { await theyWrite(n); await wait(1500); } await show(t, "inbox"); });
if (on("9")) await step("9 the kept projects, dark", async () => { await keepAll(); sim("ui", udid, "appearance", "dark"); await ctl({ delay: 5000 }); launch(); await wait(1200); shot("dark-copy"); await wait(6000); shot("dark-server"); sim("ui", udid, "appearance", "light"); });
writeFileSync("out/log.jsonl", (await log()).map((l) => JSON.stringify(l)).join("\n")); try { sim("spawn", udid, "launchctl", "print", "system"); } catch {} ad("close"); process.exit(0);
