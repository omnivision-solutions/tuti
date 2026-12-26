// A small made-up Tuti server for the phone app: 7800 the app's, 7801 the check's (it answers while the app's is down).
// POST 7801/ctl {delay, hang, fail, down}; /msg?n=1,2 (they write again); /log (the app's probe); GET /log.
import http from "node:http"; import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const S = { delay: 0, hold: false, hang: false, fail: false, down: false }; const LOG = process.env.LOG ?? "ios-check.log"; writeFileSync(LOG, "");
const say = (o) => appendFileSync(LOG, JSON.stringify(o) + "\n"); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const start = Date.now(); const iso = (minutes) => new Date(start - minutes * 60_000).toISOString();
const WORDS = "the export stops at five hundred rows when I filter by date and then open the report again in another tab".split(" ");
const text = (i, n) => Array.from({ length: n }, (_, k) => WORDS[(i * 7 + k * 3) % WORDS.length]).join(" ");
const message = (id, author, body, createdAt, more = {}) => ({ id, author, name: author === "team" ? "Olive Park" : null, channel: author === "team" ? "app" : "widget", body, note: false, attachments: [], attachmentsDropped: 0, teamText: null, language: null, translationError: null, createdAt, fromYou: author === "team", fromAddress: null, seenAt: null, emailStatus: null, emailError: null, requestId: null, ...more });
const all = Array.from({ length: 60 }, (_, i) => { const number = i + 1; const at = 5 + i * 11; const count = number === 5 ? 60 : 4 + (i % 5);
  return { number, name: `Customer ${number}`, subject: `Question ${number}: ${text(i, 5)}`, status: "open", mine: i % 2 === 0, unread: i % 3 === 0, messages: Array.from({ length: count }, (_, k) => message(`c${number}m${k}`, k % 3 === 2 ? "team" : "user", `${k + 1}. ${text(i + k, 6 + ((k * 5) % 20))}`, iso(at + (count - k) * 7))) }; });
const last = (c) => c.messages.at(-1); const byLatest = (rows) => [...rows].sort((a, b) => (last(a).createdAt < last(b).createdAt ? 1 : -1));
const user = (c) => ({ id: null, name: c.name, email: `e2e-customer-${c.number}@example.com`, verified: true });
const fields = (c) => ({ number: c.number, subject: c.subject, status: c.status, origin: "widget", user: user(c), assignee: c.mine ? { id: "owner", name: "Olive Park" } : null, spam: false, spamReason: null, handledBy: "team", priority: false, lastMessageAt: last(c).createdAt, waitingSince: null, snoozedUntil: null, createdAt: c.messages[0].createdAt, url: `http://localhost:7800/app/acme/inbox/${c.number}`, company: "Northwind", unread: c.unread });
const row = (c) => ({ ...fields(c), latestMessage: { author: last(c).author, name: last(c).name, fromYou: last(c).fromYou, fromAddress: null, line: last(c).body.slice(0, 140) }, match: null });
const inView = (view) => byLatest(all.filter((c) => (view === "open" ? c.status === "open" : view === "mine" ? c.mine && c.status !== "closed" : view === "waiting" ? c.status === "waiting" : view === "closed" ? c.status === "closed" : false)));
const VIEWS = [["open", "Needs reply"], ["mine", "Mine"], ["waiting", "Waiting on user"], ["closed", "Closed"]];
let replies = 0; const streams = new Set(); const changed = (n) => streams.forEach((r) => r.write(`event: change\ndata: ${JSON.stringify({ conversation: n })}\n\n`));
const calls = {
  "account.projects": () => ({ projects: [{ slug: "acme", name: "Acme", role: "OWNER", openConversations: inView("open").length }, { slug: "kite", name: "Kite Labs", role: "MEMBER", openConversations: 0 }] }),
  "conversations.views": () => ({ views: VIEWS.map(([view, title]) => ({ view, title, count: inView(view).length })) }),
  "conversations.list": ({ view, q, limit = 25, cursor = 0 }) => { const n = /^#(\d+)$/.exec(q ?? "")?.[1]; const rows = inView(view ?? "open").filter((c) => !q || (n ? c.number === Number(n) : c.subject.includes(q))); const from = Number(cursor); return { conversations: rows.slice(from, from + limit).map(row), nextCursor: from + limit < rows.length ? String(from + limit) : null, total: rows.length }; },
  "conversations.get": ({ number }) => { const c = all[number - 1]; if (!c) throw { status: 404, code: "NOT_FOUND", message: `There's no conversation #${number}` }; return { ...fields(c), onlineUntil: null, handBack: false, reportSpam: { blockSender: null, blockDomain: null }, notSpam: { unblocks: null, removesRule: null }, canRetryTranslation: false, posts: [], messages: c.messages }; },
  "conversations.markRead": ({ number }) => { all[number - 1].unread = false; return {}; },
  "conversations.reply": ({ number, body, requestId }) => { const c = all[number - 1]; const before = c.messages.find((m) => m.requestId === requestId); if (before) return before; const m = message(`r${++replies}`, "team", body, new Date().toISOString(), { requestId }); c.messages.push(m); c.status = "waiting"; setTimeout(() => changed(number), 50); const { fromYou, requestId: _r, fromAddress, seenAt, emailStatus, emailError, ...saved } = m; return { ...saved, keptOpen: false }; },
  "devices.register": () => ({ id: "d" }), "devices.remove": () => ({}),
};
const spec = { openapi: "3.1.0", info: { title: "Tuti API", "x-tuti-mobile": 2 }, paths: { "/conversations/{number}/messages": { post: { operationId: "conversations.reply", requestBody: { content: { "application/json": { schema: { properties: { requestId: {} } } } } } } } } };
const json = (r, status, body) => { r.writeHead(status, { "content-type": "application/json" }); r.end(JSON.stringify(body)); };
const app = http.createServer(async (q, r) => {
  const url = new URL(q.url, "http://x"); let raw = ""; for await (const c of q) raw += c; const path = url.pathname;
  if (path === "/api/live") { r.writeHead(200, { "content-type": "text/event-stream" }); r.write("retry: 3000\nevent: ready\ndata: {}\n\n"); streams.add(r); r.on("close", () => streams.delete(r)); return; }
  const name = path.replace("/api/trpc/", ""); say({ t: Date.now(), who: "server", what: `${q.method} ${name}` });
  await wait(path.startsWith("/api/trpc") ? S.delay : 0); while (path.startsWith("/api/trpc") && (S.hold === "all" || (S.hold === "reads" && q.method === "GET"))) await wait(30); if (S.hang) return;
  if (path === "/api/v1/openapi.json") return json(r, 200, spec); if (path === "/api/auth/ok") return json(r, 200, { ok: true });
  if (path === "/api/auth/get-session") return json(r, 200, { session: { id: "s" }, user: { id: "owner" } }); if (path === "/api/auth/sign-out") return json(r, 200, { success: true });
  if (path === "/api/auth/app/sign-in/email") return json(r, 200, { token: "made-up-token", cookie: "made-up=1" });
  if (S.fail) { r.writeHead(502, { "content-type": "text/html" }); return r.end("<html>Bad gateway</html>"); }
  if (!calls[name]) { say({ t: Date.now(), who: "server", what: `NO ${name}` }); return json(r, 404, { error: { json: { message: `no ${name}`, code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } } } }); }
  try { const input = q.method === "GET" ? JSON.parse(url.searchParams.get("input") ?? '{"json":{}}').json : JSON.parse(raw || '{"json":{}}').json; json(r, 200, { result: { data: { json: calls[name](input ?? {}) } } }); }
  catch (e) { json(r, e.status ?? 500, { error: { json: { message: e.message, code: -32004, data: { code: e.code ?? "INTERNAL_SERVER_ERROR", httpStatus: e.status ?? 500 } } } }); }
});
const open = () => new Promise((ok) => app.listen(7800, "127.0.0.1", ok)); await open();
http.createServer(async (q, r) => {
  const url = new URL(q.url, "http://x"); let raw = ""; for await (const c of q) raw += c;
  if (url.pathname === "/ctl") { const was = S.hang, down = S.down; Object.assign(S, JSON.parse(raw)); if (S.down && !down) { app.close(); app.closeAllConnections(); } if (!S.down && down) await open(); if (was && !S.hang) app.closeAllConnections(); say({ t: Date.now(), who: "ctl", what: raw }); }
  if (url.pathname === "/msg") for (const n of url.searchParams.get("n").split(",").map(Number)) { const c = all[n - 1]; c.messages.push(message(`c${n}x${c.messages.length}`, "user", `One more thing from customer ${n}, just now.`, new Date().toISOString())); c.status = "open"; c.unread = true; changed(n); await wait(5); }
  if (url.pathname === "/log" && q.method === "POST") for (const line of JSON.parse(raw)) say({ who: "app", ...line });
  r.end(url.pathname === "/log" && q.method === "GET" ? readFileSync(LOG) : "ok");
}).listen(7801, "127.0.0.1"); console.log("up");
