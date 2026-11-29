import { apiError as error, authenticate } from "@/server/api-auth";
import { matchOperation, OperationError } from "@/server/operations";
import { keyContext, type TrpcContext } from "@/server/trpc/context";
import { callOperation } from "@/server/trpc/server";

/**
 * The REST API: /api/v1/… → an operation (server/operations), called through the router (server/trpc) as the caller,
 * which decides whether they may. Callers send a project API key as `Authorization: Bearer tuti_…`; it decides the
 * project. Never a session: the web app's pages and the mobile app call /api/trpc. Errors are
 * `{ "error": { "code", "message" } }` with a matching status.
 */
async function handle(request: Request, { params }: RouteContext<"/api/v1/[...path]">) {
  const { path } = await params;
  const route = matchOperation(request.method, `/${path.join("/")}`);
  if (!route) {
    return error(404, "not_found", "No such endpoint");
  }
  const { operation } = route;

  const key = await authenticate(request);
  if (key instanceof Response) {
    return key;
  }
  let context: TrpcContext = keyContext(key);

  let body: unknown = {};
  const text = request.method === "GET" ? "" : await request.text();
  if (text.trim() !== "" || request.method === "POST" || request.method === "PATCH") {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      // Answered by the router once the caller may (who may comes first), with nothing of the body.
      body = {};
      context = { ...context, unreadable: new OperationError(400, "invalid_json", "Send a JSON object") };
    }
  }
  const query = Object.fromEntries(new URL(request.url).searchParams);
  // The key's project is its own (projectOf): a `project` the request sends, in its query or body, is never read, as MCP does.
  const called = await callOperation(context, operation, { ...query, ...(body as object), ...route.params, project: undefined });
  return called.ok ? Response.json(called.result) : error(called.status, called.code, called.message);
}


export { handle as DELETE, handle as GET, handle as PATCH, handle as POST };
