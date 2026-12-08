import type { Trpc } from "~/lib/trpc";

/**
 * A stand-in for the app's tRPC client (src/lib/trpc.ts) in tests: each call, `trpc.<group>.<name>.query(input)` or
 * `.mutate(input)`, goes to `answer` with the procedure's name ("account.projects") and its input.
 */
export function fakeTrpc(answer: (procedure: string, input: unknown) => Promise<unknown>): Trpc {
  const procedure = (name: string) => ({ query: (input: unknown) => answer(name, input), mutate: (input: unknown) => answer(name, input) });
  return new Proxy({}, { get: (_, group: string) => new Proxy({}, { get: (__, name: string) => procedure(`${group}.${name}`) }) }) as Trpc;
}

/** Each procedure the app calls, as the REST route its operation declares (`method`, `path`) and the app called before. */
const ROUTES: Record<string, [method: string, path: string]> = {
  "account.projects": ["GET", "/projects"],
  "conversations.activity": ["GET", "/conversations/{number}/activity"],
  "conversations.assignees": ["GET", "/inbox/assignees"],
  "conversations.get": ["GET", "/conversations/{number}"],
  "conversations.list": ["GET", "/conversations"],
  "conversations.markRead": ["POST", "/conversations/{number}/read"],
  "conversations.person": ["GET", "/conversations/{number}/person"],
  "conversations.reply": ["POST", "/conversations/{number}/messages"],
  "conversations.retryTranslation": ["POST", "/conversations/{number}/translation-retries"],
  "conversations.suggestReply": ["POST", "/conversations/{number}/suggested-reply"],
  "conversations.update": ["PATCH", "/conversations/{number}"],
  "conversations.upload": ["POST", "/inbox/uploads"],
  "conversations.views": ["GET", "/inbox/views"],
};

/** A call as a test serves and checks it: the route's path (with a GET's input as its query), and a write's method and body. */
export type RestCall = (path: string, init?: { method: string; body: unknown }) => Promise<unknown>;

/**
 * The client answering by REST route, so a test serves and checks a call by the path, method and body its operation
 * declares (`/conversations/12`, `PATCH` with `{ status: "closed" }`). Each call must name `project()`, the project
 * shown (account.projects names none).
 */
export function restTrpc(api: RestCall, project: () => string | undefined): Trpc {
  return fakeTrpc((procedure, input) => {
    const route = ROUTES[procedure];
    if (!route) {
      return Promise.reject(new Error(`unexpected ${procedure}`));
    }
    const { project: asked, number, ...rest } = (input ?? {}) as Record<string, unknown>;
    if (procedure !== "account.projects" && asked !== project()) {
      return Promise.reject(new Error(`${procedure} asked of ${String(asked)}, not the project shown`));
    }
    const [method, template] = route;
    const path = template.replace("{number}", String(number));
    if (method !== "GET") {
      return api(path, { method, body: rest });
    }
    const query = Object.entries(rest)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`);
    return query.length ? api(`${path}?${query.join("&")}`) : api(path);
  });
}
