import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus, Pressable, Text } from "react-native";

import { cached, cacheGeneration, keep, startCache } from "~/lib/offline";
import { SessionProvider, useSession } from "~/lib/session";
import { MOBILE_CALLS } from "~/lib/sign-in";

// Secure storage in memory, each write held until the test lets it land.
const mockStored = new Map<string, string>();
const mockWrites: (() => void)[] = [];
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: (key: string, value: string) => new Promise<void>((resolve) => mockWrites.push(() => (mockStored.set(key, value), resolve()))),
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));
// What's on the lock screen, taken off on signing out (never waited for: this one never answers).
const mockDismissed = jest.fn(() => new Promise<void>(() => {}));
jest.mock("expo-notifications", () => ({ ...jest.requireActual<object>("expo-notifications"), dismissAllNotificationsAsync: () => mockDismissed() }));
// The phone's id for its notifications, as the first sign-out makes it up.
jest.mock("expo-crypto", () => ({ randomUUID: () => "phone-1" }));
// The server says the session holds, and takes the sign-out.
globalThis.fetch = jest.fn(async () => new Response("{}")) as unknown as typeof fetch;

const session = { server: "https://tuti.example.com", token: "token-1", cookie: "c", project: "acme" };
const storedProject = () => (JSON.parse(mockStored.get("session") ?? "null") as { project?: string } | null)?.project;

/** Lets every write waiting so far land, newest first, until none are left. */
async function landWrites() {
  while (mockWrites.length) {
    await act(async () => mockWrites.splice(0).reverse().forEach((land) => land()));
  }
}

function Harness() {
  const { session, setProject, signOut, signIn, trpc, outdated } = useSession();
  return (
    <>
      <Text testID="project">{session === null ? "signed out" : (session?.project ?? "")}</Text>
      <Text testID="server">{outdated ? "outdated" : trpc ? "calls" : "no calls"}</Text>
      <Pressable onPress={() => void setProject("kite").catch(() => {})}>
        <Text>Kite</Text>
      </Pressable>
      <Pressable onPress={() => void setProject("orbit").catch(() => {})}>
        <Text>Orbit</Text>
      </Pressable>
      <Pressable onPress={() => void signOut()}>
        <Text>Sign out</Text>
      </Pressable>
      <Pressable onPress={() => void signIn({ server: "https://tuti.example.com", token: "token-2", cookie: "c2" })}>
        <Text>Sign in</Text>
      </Pressable>
      <Pressable onPress={() => void trpc?.account.projects.query({}).catch(() => {})}>
        <Text>Call the router</Text>
      </Pressable>
    </>
  );
}

afterEach(() => {
  mockStored.clear();
  mockWrites.length = 0;
});

describe("choosing a project", () => {
  it("keeps the latest choice, however the saves land", async () => {
    mockStored.set("session", JSON.stringify(session));
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    expect(await screen.findByText("acme")).toBeTruthy();

    await fireEvent.press(screen.getByText("Kite"));
    await fireEvent.press(screen.getByText("Orbit"));
    await landWrites();

    expect(screen.getByTestId("project")).toHaveTextContent("orbit");
    expect(storedProject()).toBe("orbit");
  });

  it("writes nothing back once signed out meanwhile", async () => {
    mockStored.set("session", JSON.stringify(session));
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    await screen.findByText("acme");

    await fireEvent.press(screen.getByText("Kite"));
    await fireEvent.press(screen.getByText("Sign out"));
    await landWrites();

    expect(screen.getByTestId("project")).toHaveTextContent("signed out");
    expect(mockStored.has("session")).toBe(false);
  });
});

/** Something kept by "owner-0", checked to be there (the cache started before the load's generation is read). */
function keepFixture() {
  const owner = startCache("owner-0");
  keep("kept", { rows: [] }, cacheGeneration(), owner);
  expect(cached("kept", owner)).not.toBeNull();
}

describe("signing in", () => {
  it("starts with nothing kept, however the last session went (a restored phone, a lost keystore)", async () => {
    // Kept by an earlier session that never signed out here.
    keepFixture();
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    expect(await screen.findByText("signed out")).toBeTruthy();

    await fireEvent.press(screen.getByText("Sign in"));
    await landWrites();
    expect(cached("kept", "owner-0")).toBeNull();
    // The new session owns the cache from now on: kept with its owner, it reads back.
    const owner = (JSON.parse(mockStored.get("session")!) as { owner?: string }).owner;
    expect(owner).toBeTruthy();
    keep("mine", { rows: [] }, cacheGeneration(), owner);
    expect(cached("mine", owner)).not.toBeNull();
  });
});

describe("signing out", () => {
  // Something kept to read offline, from this account.
  beforeEach(keepFixture);

  it("removes the phone's registration first, without waiting for it", async () => {
    mockStored.set("session", JSON.stringify(session));
    const asked: string[] = [];
    // The server never answers the removal.
    jest.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      asked.push(`${init?.method} ${String(url)}`);
      return String(url).includes("/api/trpc/devices.remove") ? new Promise<never>(() => {}) : new Response("{}");
    });
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    await screen.findByText("acme");

    await fireEvent.press(screen.getByText("Sign out"));
    await landWrites();

    expect(screen.getByTestId("project")).toHaveTextContent("signed out");
    expect(mockStored.has("session")).toBe(false);
    const removal = asked.indexOf("POST https://tuti.example.com/api/trpc/devices.remove");
    expect(removal).toBeGreaterThan(-1);
    expect(removal).toBeLessThan(asked.indexOf("POST https://tuti.example.com/api/auth/sign-out"));
    // The notifications shown go too, and what was kept to read offline.
    expect(mockDismissed).toHaveBeenCalled();
    expect(cached("kept", "owner-0")).toBeNull();
  });

  it("takes the notifications shown off when the server ends the session too, and gives the phone a new id", async () => {
    mockStored.set("session", JSON.stringify(session));
    mockStored.set("device-id", "id-of-the-ended-session");
    mockDismissed.mockClear();
    // The router says 401, and reading the session then says it's over (null).
    let over = false;
    jest.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes("/api/trpc/")) {
        over = true;
        return Response.json({ error: { json: { message: "Sign in again", code: -32001, data: { code: "UNAUTHORIZED", httpStatus: 401 } } } }, { status: 401 });
      }
      return path.endsWith("/get-session") ? Response.json(over ? null : { session: {} }) : new Response("{}");
    });
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    await screen.findByText("acme");

    await fireEvent.press(screen.getByText("Call the router"));
    await landWrites();

    expect(await screen.findByText("signed out")).toBeTruthy();
    expect(mockDismissed).toHaveBeenCalled();
    expect(cached("kept", "owner-0")).toBeNull();
    // A push sent before the end and delivered after names the old id, which no longer passes as this sign-in's.
    await landWrites();
    expect(mockStored.get("device-id")).toBe("phone-1");
  });
});

describe("the session's server", () => {
  /** Tuti's spec as a server serves it; `mobile`, the app's own calls it serves (none: from before them). */
  const spec = (mobile?: number) =>
    Response.json({
      openapi: "3.1.0",
      info: { title: "Tuti API", ...(mobile !== undefined && { "x-tuti-mobile": mobile }) },
      paths: { "/conversations/{number}/messages": { post: { operationId: "conversations.reply", requestBody: { content: { "application/json": { schema: { properties: { requestId: {} } } } } } } } },
    });

  it("is said to be outdated on launch when it hasn't updated to the app's own calls, nothing is asked of it, and it's used again once it has", async () => {
    mockStored.set("session", JSON.stringify(session));
    const asked: string[] = [];
    let served = spec;
    let wifiLogin = false;
    jest.mocked(globalThis.fetch).mockImplementation(async (url) => {
      asked.push(String(url));
      if (wifiLogin) {
        return new Response("<html>Sign in to the Wi-Fi</html>", { headers: { "content-type": "text/html" } });
      }
      return String(url).endsWith("/api/v1/openapi.json") ? served() : new Response("{}");
    });
    let comeBack: (state: AppStateStatus) => void = () => {};
    // Kept for the rest of the file: a later test's unmount removes what this one's render subscribed.
    jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
      comeBack = listener as typeof comeBack;
      return { remove: () => {} };
    });
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    expect(await screen.findByText("outdated")).toBeTruthy();
    // Still signed in, for when it's updated; no router to call meanwhile.
    expect(screen.getByTestId("project")).toHaveTextContent("acme");
    await fireEvent.press(screen.getByText("Call the router"));
    expect(asked.filter((url) => url.includes("/api/trpc/"))).toEqual([]);

    // Back behind a Wi-Fi login page, which answers everything: not Tuti's answer, so still outdated.
    wifiLogin = true;
    await act(async () => comeBack("active"));
    await waitFor(() => expect(asked.filter((url) => url.endsWith("/api/auth/ok")).length).toBeGreaterThan(0));
    await act(async () => {});
    expect(screen.getByTestId("server")).toHaveTextContent("outdated");

    // Updated meanwhile: seen as the app comes back to the foreground, however soon after the last check.
    wifiLogin = false;
    served = () => spec(MOBILE_CALLS);
    await act(async () => comeBack("active"));
    expect(await screen.findByText("calls")).toBeTruthy();
  });

  it("keeps the session on a 401 from the router while it still holds (a server older than the app's token), and ends it once it doesn't", async () => {
    mockStored.set("session", JSON.stringify(session));
    let holds = true;
    let reads = 0;
    jest.mocked(globalThis.fetch).mockImplementation(async (url) => {
      const path = String(url);
      reads += path.endsWith("/get-session") ? 1 : 0;
      if (path.endsWith("/api/v1/openapi.json")) {
        return spec(MOBILE_CALLS);
      }
      if (path.includes("/api/trpc/")) {
        return Response.json({ error: { json: { message: "Sign in again", code: -32001, data: { code: "UNAUTHORIZED", httpStatus: 401 } } } }, { status: 401 });
      }
      return path.endsWith("/get-session") ? Response.json(holds ? { session: {} } : null) : new Response("{}");
    });
    await render(
      <SessionProvider>
        <Harness />
      </SessionProvider>,
    );
    expect(await screen.findByText("calls")).toBeTruthy();
    await waitFor(() => expect(reads).toBe(1));

    // The 401 has the session read again: it holds, so nothing changes.
    await fireEvent.press(screen.getByText("Call the router"));
    await waitFor(() => expect(reads).toBe(2));
    await landWrites();
    expect(screen.getByTestId("project")).toHaveTextContent("acme");

    holds = false;
    await fireEvent.press(screen.getByText("Call the router"));
    await landWrites();
    expect(await screen.findByText("signed out")).toBeTruthy();
  });
});
