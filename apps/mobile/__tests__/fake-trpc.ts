import type { Trpc } from "~/lib/trpc";

/**
 * A stand-in for the app's tRPC client (src/lib/trpc.ts) in tests: each call, `trpc.<group>.<name>.query(input)` or
 * `.mutate(input)`, goes to `answer` with the procedure's name ("account.projects") and its input.
 */
export function fakeTrpc(answer: (procedure: string, input: unknown) => Promise<unknown>): Trpc {
  const procedure = (name: string) => ({ query: (input: unknown) => answer(name, input), mutate: (input: unknown) => answer(name, input) });
  return new Proxy({}, { get: (_, group: string) => new Proxy({}, { get: (__, name: string) => procedure(`${group}.${name}`) }) }) as Trpc;
}
