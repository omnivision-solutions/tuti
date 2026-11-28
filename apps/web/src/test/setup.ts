import { vi } from "vitest";

// Emails go to a local SMTP fake, readable through `mailbox`.
import "./mailbox";

// Server actions run outside a Next.js request: the signed-in user comes from
// actAs() (apps/web/src/test/helpers.ts) and cache refreshes are no-ops.
vi.mock("next/headers", () => import("./next-headers"));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {} }));
// Pages are rendered outside the app too: a client component's router (a save's refresh after it) has no app router to
// reach, so its useRouter is a stand-in; redirect() and notFound() stay Next's, as tests read their digests.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
}));
