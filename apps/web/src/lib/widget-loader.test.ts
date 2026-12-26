import { expect, test, vi } from "vitest";

import { WIDGET_ICONS } from "./widget-icons";
import { widgetLoader } from "./widget-loader";

test("the loader is valid JavaScript with the portal template and the slug check built in", () => {
  const script = widgetLoader("https://{project}.tuti.example");
  expect(() => new Function(script)).not.toThrow();
  expect(script).toContain('"https://{project}.tuti.example".replace("{project}", slug)');
  expect(script).toContain("/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)");
  // Text goes in with textContent; nothing builds HTML from strings.
  expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
  // Customers' pages don't download our comments. They're taken out line by line, so no string may span lines (a template
  // literal, a line ending in a backslash): a line of it starting with // would go too.
  expect(script).not.toMatch(/^[ \t]*\/\//m);
  expect(script).not.toMatch(/`|\\$/m);
});

test("sign-in tokens go to the panel only, on the portal's origin, when it asks", () => {
  const script = widgetLoader("https://{project}.tuti.example");
  // postMessage to the frame names its origin; never "*" for a token.
  expect(script).toMatch(/target\.postMessage\(\{ type: "tuti:identify", token: token \}, origin\)/);
  expect(script).not.toMatch(/postMessage\([^)]*token[^)]*"\*"\)/);
  // Messages count only from the panel's own window and origin.
  expect(script).toContain("if (!event.source || event.origin !== origin) return;");
  expect(script).toContain("var from = frameOf(event.source);\n    if (!from) return;");
});

/** The sign-in answers (`token`, a string or null) the loader handed a panel's window, not that it's asking for one. */
const handedTo = (panel: { postMessage: ReturnType<typeof vi.fn> }) =>
  panel.postMessage.mock.calls.map(([message]) => message as { type?: string }).filter((message) => message.type === "tuti:identify" && "token" in message);

/** Just enough DOM to run the loader: elements with attributes, styles, children and bubbling clicks. */
class FakeElement {
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: unknown[] = [];
  parent: FakeElement | null = null;
  listeners: Record<string, ((event: object) => void)[]> = {};
  [property: string]: unknown;
  constructor(
    readonly tagName: string,
    private readonly page: FakePage,
  ) {}
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  appendChild<T>(child: T) {
    if (child instanceof FakeElement) child.parent = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parent = null;
    return child;
  }
  get parentNode() {
    return this.parent;
  }
  cloneNode() {
    const copy = new FakeElement(this.tagName, this.page);
    this.attributes.forEach((value, name) => copy.setAttribute(name, value));
    return copy;
  }
  replaceChild(child: FakeElement, old: FakeElement) {
    child.parent = this;
    this.children[this.children.indexOf(old)] = child;
    return old;
  }
  addEventListener(type: string, listener: (event: object) => void) {
    (this.listeners[type] ??= []).push(listener);
  }
  /** The options of the last focus() call here (preventScroll). */
  focusOptions?: FocusOptions;
  focus(options?: FocusOptions) {
    this.focusOptions = options;
    // Nothing hidden, or not in the page, takes focus.
    if (this.ancestors().some((element) => element.style.visibility === "hidden") || !this.page.document.contains(this)) return;
    const from = this.page.document.activeElement;
    this.page.document.activeElement = this;
    this.listeners.focus?.forEach((listener) => listener({}));
    // Bubbles, saying where focus came from.
    for (const element of this.ancestors()) element.listeners.focusin?.forEach((listener) => listener({ target: this, relatedTarget: from }));
  }
  closest(selector: string) {
    const name = /^\[([\w-]+)\]$/.exec(selector)![1]!;
    return this.ancestors().find((element) => element.hasAttribute(name)) ?? null;
  }
  /** This element, its parent, and so on up. */
  ancestors(): FakeElement[] {
    return [this, ...(this.parent?.ancestors() ?? [])];
  }
  contains(element: unknown) {
    return element instanceof FakeElement && element.ancestors().includes(this);
  }
  /** The launcher's name: what screen readers say, and its tooltip. */
  get accessibleName() {
    return { label: this.getAttribute("aria-label"), title: this.title };
  }
  /** The launcher's icon: a built-in one's paths, or an image's address. */
  get icon() {
    const icon = this.children[0] as FakeElement;
    return icon.tagName === "img" ? { src: icon.src } : (icon.children as FakeElement[]).map((path) => path.getAttribute("d"));
  }
  /** A click that bubbles up to the document (with modifier keys, or already cancelled, from `init`); says whether the default was prevented. */
  click(init: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; defaultPrevented?: boolean } = {}) {
    const event = { button: 0, ...init, target: this, defaultPrevented: init.defaultPrevented ?? false, preventDefault: () => (event.defaultPrevented = true) };
    for (const element of this.ancestors()) {
      element.listeners.click?.forEach((listener) => listener(event));
    }
    this.page.documentListeners.click?.forEach((listener) => listener(event));
    return event.defaultPrevented;
  }
}

type FakePage = ReturnType<typeof loadWidget>;

/**
 * Runs the loader on a fake page whose script tag has `attributes`, with /api/widget/latest answering
 * `latest`, /api/widget/seen answering `seen` and this browser having seen announcements up to `seenHere`.
 */
function loadWidget({ attributes = {}, settings, latest = { latest: null, launcher: null }, seen = null, messages = 0, privateLatest, seenAfter, seenHere, narrow = false, motion, before, own = null, browserLanguages, latestAfter, mine, react, card }: {
  /** The popup's card /api/widget/seen gives the bearer of each token (the newest announcement they may read); none by default. */
  card?: (token: string) => object | undefined;
  /** The reactions /api/widget/seen says the bearer of each token left on the entry it's asked about, and on its card. */
  mine?: (token: string) => string[];
  /** Its answer to a reaction saved (PUT { entry, reaction, reacted }): `{ reactions }`, the entry's counts; null, a refusal. */
  react?: (body: { entry: string; reaction: string; reacted: boolean }) => Promise<object | null>;
  /** /api/widget/latest answers once this settles (a slow server). */
  latestAfter?: Promise<void>;
  attributes?: Record<string, string>;
  /** The browser's languages (navigator.languages); none by default. */
  browserLanguages?: string[];
  /** Tuti's own portal (widgetLoader's `own`). */
  own?: { slug: string; url: string } | null;
  /** Whether the browser animates (elements have `animate`), and whether the visitor asked for less motion. */
  motion?: "full" | "reduced";
  settings?: object;
  /** Whether the screen is narrow (max-width: 640px). */
  narrow?: boolean;
  /** Builds the page's own elements before the script runs. */
  before?: (page: FakePage) => void;
  /** null: the request fails; "hang": it never answers. */
  latest?: object | null | "hang";
  /** What this person has seen on any device; "fail": the request fails. */
  seen?: string | null | "fail";
  /** How many of the team's messages (support inbox) this person hasn't seen. */
  messages?: number;
  /**
   * On a private portal, the latest announcement /api/widget/seen tells this person (null: none, or they may not read it),
   * or, per person, what it tells the bearer of each token (answering when that settles).
   */
  privateLatest?: string | null | ((token: string) => Promise<string | null>);
  /** /api/widget/seen answers once this settles (a slow request). */
  seenAfter?: Promise<void>;
  seenHere?: string;
}) {
  const documentListeners: Record<string, ((event: object) => void)[]> = {};
  const windowListeners: Record<string, ((event: object) => void)[]> = {};
  const stored = new Map<string, string>(seenHere ? [["tuti:seen:acme", seenHere]] : []);
  const mediaLists: { matches: boolean; onchange: (() => void) | null }[] = [];
  const observers: (() => void)[] = [];
  // What each observer watches (MutationObserver's options).
  const watching: { attributeFilter?: string[] }[] = [];
  const page = {
    documentListeners,
    windowListeners,
    mediaLists,
    /** What the script's MutationObservers watch. */
    watching,
    /** The page changed: what MutationObserver tells the script. */
    mutated() {
      observers.forEach((callback) => callback());
    },
    /** The screen becomes narrow or wide. */
    resize(narrow: boolean) {
      for (const list of mediaLists.filter((list) => list.onchange)) {
        list.matches = narrow;
        list.onchange!();
      }
    },
    /** Every animation run, as [keyframes, options, the animation]. */
    animations: [] as [object[], { duration: number }, { cancelled: boolean; reversed: number; onfinish: (() => void) | null; cancel(): void; reverse(): void }][],
    /** A key pressed on the page. */
    press(key: string) {
      documentListeners.keydown?.forEach((listener) => listener({ key }));
    },
    /** A message from `source` (a window) on `origin`. */
    message(source: unknown, data: unknown, origin = "https://acme.tuti.example") {
      windowListeners.message?.forEach((listener) => listener({ source, origin, data }));
    },
    get backdrop() {
      return page.body.children.find((child) => (child as FakeElement).tagName === "div" && (child as FakeElement).id !== "tuti-widget") as
        | FakeElement
        | undefined;
    },
    /** The page's inline panels. */
    get inlineFrames() {
      return page.document.querySelectorAll("[data-tuti-inline]").flatMap((element) => element.children as FakeElement[]);
    },
    document: {
      activeElement: null as unknown,
      body: null as unknown as FakeElement,
      currentScript: null as unknown as FakeElement,
      createElement: (tag: string) => {
        const element = new FakeElement(tag, page);
        if (motion) {
          element.animate = (keyframes: object[], options: { duration: number }) => {
            const animation = {
              cancelled: false,
              reversed: 0,
              onfinish: null as (() => void) | null,
              cancel: () => void (animation.cancelled = true),
              reverse: () => void animation.reversed++,
            };
            page.animations.push([keyframes, options, animation]);
            return animation;
          };
        }
        // An iframe's window, for messages to and from it.
        if (tag === "iframe") element.contentWindow = { postMessage: vi.fn() };
        return element;
      },
      createElementNS: (namespace: string, tag: string) => {
        expect(namespace).toBe("http://www.w3.org/2000/svg");
        return new FakeElement(tag, page);
      },
      createTextNode: (text: string) => ({ nodeValue: text }),
      // The portal's own tag, which a copy elsewhere gives way to: none on these pages.
      querySelector: () => null,
      querySelectorAll: (selector: string) => {
        const name = /^\[([\w-]+)\]$/.exec(selector)![1]!;
        const all = (element: FakeElement): FakeElement[] =>
          element.children.flatMap((child) => (child instanceof FakeElement ? [child, ...all(child)] : []));
        return all(page.document.body).filter((element) => element.hasAttribute(name));
      },
      addEventListener: (type: string, listener: (event: object) => void) => (documentListeners[type] ??= []).push(listener),
      contains: (element: FakeElement) => {
        for (let e: FakeElement | null = element; e; e = e.parent) if (e === page.document.body) return true;
        return false;
      },
    },
    window: {
      TutiSettings: settings,
      ...(browserLanguages && { navigator: { languages: browserLanguages, language: browserLanguages[0] } }),
      matchMedia: (query: string) => {
        const list = {
          matches: (narrow && query === "(max-width: 640px)") || (motion === "reduced" && query === "(prefers-reduced-motion: reduce)"),
          media: query,
          onchange: null as (() => void) | null,
        };
        mediaLists.push(list);
        return list;
      },
      MutationObserver: class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe(_target: unknown, options: { attributeFilter?: string[] }) {
          watching.push(options);
        }
      },
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
      addEventListener: (type: string, listener: (event: object) => void) => (windowListeners[type] ??= []).push(listener),
      fetch: vi.fn(async (url: string, init?: { headers?: Record<string, string>; body?: string; method?: string }) => {
        if (react && init?.method === "PUT") {
          const body = JSON.parse(init.body!) as { entry: string; reaction: string; reacted: boolean };
          const answer = await react(body);
          return answer ? { ok: true, json: async () => answer } : { ok: false, json: async () => ({ error: "No" }) };
        }
        if (url.startsWith("https://app.tuti.example/api/widget/seen?")) {
          if (seen === "fail") throw new TypeError("Failed to fetch");
          await seenAfter;
          const told = typeof privateLatest === "function" ? await privateLatest(init!.headers!.authorization!.slice("Bearer ".length)) : privateLatest;
          const bearer = init!.headers!.authorization!.slice("Bearer ".length);
          const announcement = card?.(bearer);
          const reactions = mine && url.includes("&entry=") ? mine(bearer) : undefined;
          const cardReactions = mine && announcement ? mine(bearer) : undefined;
          return { ok: true, json: async () => ({ seen, messages, ...(told !== undefined && { latest: told }), ...(announcement && { announcement, cardReactions }), ...(reactions && { reactions }) }) };
        }
        if (latest === "hang") return new Promise(() => {});
        await latestAfter;
        if (!latest) throw new TypeError("Failed to fetch");
        return { ok: true, json: async () => structuredClone(latest) };
      }),
    } as Record<string, unknown>,
    get body() {
      return page.document.body;
    },
    get button() {
      return page.body.children.find((child) => (child as FakeElement).tagName === "button") as FakeElement | undefined;
    },
    /** The popup's card for a new announcement, if it's showing. */
    get popup() {
      return page.body.children.find((child) => (child as FakeElement).getAttribute?.("role") === "region") as FakeElement | undefined;
    },
    get panel() {
      return page.body.children.find((child) => (child as FakeElement).id === "tuti-widget") as FakeElement;
    },
    get frame() {
      return page.panel.children.find((child) => (child as FakeElement).tagName === "iframe") as FakeElement | undefined;
    },
    /** Calls to /api/widget/seen. */
    get seenRequests() {
      return (page.window.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes("/api/widget/seen"));
    },
    get stored() {
      return stored;
    },
    /** The panel saying the visitor has seen announcements up to `at`. */
    seen(at: string) {
      page.windowListeners.message?.forEach((listener) =>
        listener({ source: (page.frame as unknown as { contentWindow?: unknown }).contentWindow, origin: "https://acme.tuti.example", data: { type: "tuti:seen", at } }),
      );
    },
    get Tuti() {
      return page.window.Tuti as {
        identify(getToken: () => unknown): void;
        open(options?: object): void;
        close(): void;
        setTheme(theme: unknown): void;
        unseen(): boolean;
        on(name: string, callback: (unseen: boolean) => void): void;
      };
    },
  };
  page.document.body = new FakeElement("body", page);
  const script = new FakeElement("script", page);
  script.src = "https://app.tuti.example/api/widget.js";
  script.setAttribute("data-project", "acme");
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
  page.document.currentScript = script;
  before?.(page);
  new Function("window", "document", "fetch", widgetLoader("https://{project}.tuti.example", own))(
    page.window,
    page.document,
    page.window.fetch,
  );
  return page;
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The floating panel's page has loaded. */
const loaded = (page: FakePage) => page.frame!.listeners.load?.forEach((listener) => listener({}));

test("a translated launcher label carries its language on the panels it names, never on the button (its name mixes in the script's words); one as written carries none", async () => {
  const translated = loadWidget({
    before: (page) => void inlineMount(page),
    latest: { latest: null, launcher: { label: "Hilfe & Ideen", lang: "de", color: null, textColor: null, position: "bottom-right", icon: "chat", iconUrl: null } },
  });
  await settled();
  expect(translated.button!.getAttribute("lang")).toBeNull();
  expect(translated.inlineFrames[0]!.getAttribute("lang")).toBe("de");
  translated.Tuti.open();
  expect(translated.frame!.getAttribute("lang")).toBe("de");
  const written = loadWidget({ latest: { latest: null, launcher: { label: "Help & ideas", color: null, textColor: null, position: "bottom-right", icon: "chat", iconUrl: null } } });
  await settled();
  expect(written.button!.getAttribute("lang")).toBeNull();
  written.Tuti.open();
  expect(written.frame!.getAttribute("lang")).toBeNull();
});

test("the launcher shows the team's name, colour, corner and icon once the app has said what they are", async () => {
  const page = loadWidget({
    before: (page) => void inlineMount(page),
    latest: { latest: null, launcher: { label: "Help & ideas", color: "#5b21b6", textColor: "#ffffff", position: "bottom-left", icon: "megaphone", iconUrl: null } },
  });
  expect(page.window.fetch).toHaveBeenCalledWith("https://app.tuti.example/api/widget/latest?project=acme");
  // Not before, so it doesn't change under the visitor's pointer.
  expect(page.button).toBeUndefined();
  await settled();
  const button = page.button!;
  // A round button with an icon in its text colour; the name is for screen readers and the tooltip.
  expect(button.accessibleName).toEqual({ label: "Help & ideas", title: "Help & ideas" });
  expect(button.icon).toEqual(WIDGET_ICONS.megaphone);
  expect((button.children[0] as FakeElement).getAttribute("stroke")).toBe("currentColor");
  expect(button.style).toMatchObject({ width: "56px", height: "56px", borderRadius: "999px", background: "#5b21b6", color: "#ffffff", left: "20px", right: "auto" });
  expect(page.panel.style).toMatchObject({ left: "20px", right: "auto" });
  // Never over a Tuti portal's header (its height, where the page has one; nothing elsewhere), except on a window too short
  // to leave it a usable panel: then at least 360px (or all the window leaves without the header, if that's less).
  const height = (window: number, header: number | null) =>
    new Function(
      `return ${page.panel.style.height!.replaceAll("min(", "Math.min(").replaceAll("max(", "Math.max(").replaceAll("calc(", "(").replaceAll("100dvh", String(window)).replaceAll("var(--portal-header-height, 0px)", String(header ?? 0)).replaceAll("px", "")};`,
    )() as number;
  expect(height(900, null)).toBe(720); // a customer's site: 720px at most
  expect(height(700, null)).toBe(588); // a shorter window: all it leaves above the launcher (700 - 112)
  expect(height(720, 65)).toBe(543); // a laptop on the portal: 720 - 112 - 65, clear of the header
  expect(height(500, 65)).toBe(360); // a phone on its side: usable rather than 323px
  expect(height(420, 65)).toBe(308); // shorter still: all the window leaves (420 - 112)
  // The panel is named after the button that opens it, and so is one already in the page.
  expect(page.inlineFrames[0]!.title).toBe("Help & ideas");
  page.Tuti.open();
  expect(page.frame!.title).toBe("Help & ideas");
});

test("the team's own icon is an image; one that doesn't load, an image without its address, or an unknown icon, is the chat bubble", async () => {
  const launcher = { label: "Help", color: null, position: "bottom-right" };
  const own = loadWidget({ latest: { latest: null, launcher: { ...launcher, icon: "image", iconUrl: "https://app.tuti.example/api/media/m1/w480.webp?s=x" } } });
  await settled();
  expect(own.button!.icon).toEqual({ src: "https://app.tuti.example/api/media/m1/w480.webp?s=x" });
  expect((own.button!.children[0] as FakeElement).alt).toBe("");
  // One that doesn't load is the chat bubble.
  (own.button!.children[0] as FakeElement & { onerror(): void }).onerror();
  expect(own.button!.icon).toEqual(WIDGET_ICONS.chat);
  for (const icon of [{ icon: "image", iconUrl: null }, { icon: "toString" }, { icon: "rocket" }]) {
    const page = loadWidget({ latest: { latest: null, launcher: { ...launcher, ...icon } } });
    await settled();
    expect(page.button!.icon).toEqual(WIDGET_ICONS.chat);
  }
});

test("without settings (or without an answer) the launcher is the green chat bubble named Feedback, bottom right", async () => {
  for (const latest of [{ latest: null, launcher: null }, null]) {
    const page = loadWidget({ latest });
    await settled();
    expect(page.button!.accessibleName).toEqual({ label: "Feedback", title: "Feedback" });
    expect(page.button!.icon).toEqual(WIDGET_ICONS.chat);
    expect(page.button!.style).toMatchObject({ right: "20px", background: "oklch(0.529 0.125 155)" });
    expect(page.Tuti.unseen()).toBe(false);
  }
});

test("if the app doesn't answer, the button shows up after 3 seconds anyway", () => {
  vi.useFakeTimers();
  try {
    const page = loadWidget({ latest: "hang" });
    vi.advanceTimersByTime(2999);
    expect(page.button).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(page.button!.accessibleName.label).toBe("Feedback");
  } finally {
    vi.useRealTimers();
  }
});

/** What /api/widget/latest says of the look, with what isn't the look's (never kept). */
const LOOK = {
  launcher: { label: "Hilfe", lang: "de", color: "#5b21b6", textColor: "#ffffff", position: "bottom-left", icon: "image", iconUrl: "https://app.tuti.example/api/media/m1/w480.webp?s=x" },
  colorScheme: "dark",
  languages: ["en", "de"],
};
const SAID = { ...LOOK, latest: "2026-10-18T10:00:00.000Z", now: "2026-10-18T12:00:00.000Z", inbox: true, hidden: ["docs"] };
/** The next page view in a browser that has had one (its localStorage), as `with` has it. */
const nextView = (first: FakePage, options: Parameters<typeof loadWidget>[0] = {}) =>
  loadWidget({ browserLanguages: ["de"], ...options, before: (page) => (first.stored.forEach((value, key) => page.stored.set(key, value)), options.before?.(page)) });
const buttons = (page: FakePage) => page.body.children.filter((child) => (child as FakeElement).tagName === "button");

test("a browser that has shown the button draws it at once as it last looked; the dot waits for the answer, which leaves the same look as it is", async () => {
  const first = loadWidget({ latest: SAID, browserLanguages: ["de"] });
  expect(first.button).toBeUndefined();
  await settled();
  // The look and what it was the answer to, nothing else.
  expect(JSON.parse(first.stored.get("tuti:look:acme")!)).toEqual({ ...LOOK, url: "https://app.tuti.example/api/widget/latest?project=acme&language=de" });
  const page = nextView(first, { latest: SAID });
  const button = page.button!;
  expect(button.accessibleName).toEqual({ label: "Hilfe", title: "Hilfe" });
  expect(button.icon).toEqual({ src: LOOK.launcher.iconUrl });
  expect(button.style).toMatchObject({ background: "#5b21b6", color: "#ffffff", left: "20px", right: "auto" });
  expect(page.panel.style.left).toBe("20px");
  const dot = button.children[1] as FakeElement;
  const image = button.children[0];
  expect([dot.style.display, page.Tuti.unseen()]).toEqual(["none", false]);
  await settled();
  expect([dot.style.display, page.Tuti.unseen()]).toEqual(["block", true]);
  expect(buttons(page)).toEqual([button]);
  // Not a new image, which would blink.
  expect(button.children[0]).toBe(image);
});

test("a look that changed since is put right on the same button; with the project gone, it's the default one, as on a first visit", async () => {
  const first = loadWidget({ latest: SAID, browserLanguages: ["de"] });
  await settled();
  const plain = { name: "Feedback", icon: WIDGET_ICONS.chat, background: "oklch(0.529 0.125 155)" };
  const refused = (page: FakePage) => void (page.window.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: "Unknown project" }) })));
  for (const { now, before, look, kept } of [
    { now: { latest: null, launcher: { label: "Help", color: "#0f766e", textColor: "#ffffff", position: "bottom-right", icon: "megaphone", iconUrl: null } }, look: { name: "Help", icon: WIDGET_ICONS.megaphone, background: "#0f766e" }, kept: true },
    { now: { latest: null, launcher: null }, look: plain, kept: false },
    { before: refused, look: plain, kept: false },
  ]) {
    const page = nextView(first, { latest: now, before });
    const button = page.button!;
    page.Tuti.open();
    expect(page.frame!.getAttribute("lang")).toBe("de");
    await settled();
    expect(buttons(page)).toEqual([button]);
    expect({ name: button.accessibleName.label, icon: button.icon, background: button.style.background }).toEqual(look);
    expect(button.style).toMatchObject({ right: "20px", left: "auto" });
    expect(page.panel.style).toMatchObject({ right: "20px", left: "auto" });
    expect(page.frame!.title).toBe(look.name);
    expect(page.frame!.getAttribute("lang")).toBeNull();
    expect(page.stored.has("tuti:look:acme")).toBe(kept);
  }
});

test("with no real answer (an outage, a rate limit, no network, a body that isn't JSON) the button drawn from the last look stays, as does what's kept; the dot and the popup go by nothing said", async () => {
  const first = loadWidget({ latest: SAID, browserLanguages: ["de"] });
  await settled();
  const answers = {
    outage: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    limit: async () => ({ ok: false, status: 429, json: async () => ({ error: "Too many requests" }) }),
    network: async () => Promise.reject(new TypeError("Failed to fetch")),
    html: async () => ({ ok: true, status: 200, json: async () => JSON.parse("<!doctype html>") }),
  };
  for (const [name, answer] of Object.entries(answers)) {
    const before = (page: FakePage) => void (page.window.fetch = vi.fn(answer));
    const page = nextView(first, { before });
    const button = page.button!;
    const drawn = { ...button.style };
    const image = button.children[0];
    await settled();
    expect(buttons(page), name).toEqual([button]);
    expect(button.accessibleName, name).toEqual({ label: "Hilfe", title: "Hilfe" });
    expect([button.style, button.children[0]], name).toEqual([drawn, image]);
    expect([page.Tuti.unseen(), page.popup], name).toEqual([false, undefined]);
    expect(page.stored.get("tuti:look:acme"), name).toBe(first.stored.get("tuti:look:acme"));
    // Nothing kept: the default one, as before.
    const fresh = loadWidget({ before });
    await settled();
    expect(fresh.button!.accessibleName.label, name).toBe("Feedback");
    expect(fresh.stored.has("tuti:look:acme"), name).toBe(false);
  }
});

test("the last look is only for the same project, server and language, and what the site picks itself wins over it", async () => {
  const first = loadWidget({ latest: SAID, browserLanguages: ["de"] });
  await settled();
  const hang = { latest: "hang" } as const;
  const elsewhere: NonNullable<Parameters<typeof loadWidget>[0]>[] = [
    { browserLanguages: ["en"] },
    { attributes: { "data-locale": "fr" } },
    { attributes: { "data-project": "other" } },
    { before: (page) => void (page.document.currentScript.src = "https://self-hosted.example/api/widget.js") },
    { attributes: { "data-hide-launcher": "" } },
    { settings: { hideLauncher: true } },
    { attributes: { "data-display": "inline" } },
  ];
  for (const options of elsewhere) {
    expect(nextView(first, { ...hang, ...options }).button).toBeUndefined();
  }
  // Without the team's own colour, in the site's light or dark over the project's.
  const green = { ...SAID, launcher: { ...LOOK.launcher, color: null, textColor: null } };
  const plain = loadWidget({ latest: green, browserLanguages: ["de"] });
  await settled();
  expect(nextView(plain, hang).button!.style.background).toBe("oklch(0.759 0.168 154.6)");
  expect(nextView(plain, { ...hang, attributes: { "data-theme": "light" } }).button!.style.background).toBe("oklch(0.529 0.125 155)");
});

test("a localStorage that's blocked, full or holding something else never stops the page: the button comes with the answer, and nothing kept is taken but a look", async () => {
  const url = "https://app.tuti.example/api/widget/latest?project=acme";
  const { launcher } = LOOK;
  for (const kept of [
    "{",
    "null",
    "1",
    '"a string"',
    "[]",
    JSON.stringify({ url }),
    JSON.stringify({ url, launcher: "<img>" }),
    JSON.stringify({ url, launcher: { ...launcher, color: "url(https://evil.example/x)" } }),
    JSON.stringify({ url, launcher: { ...launcher, textColor: "url(https://evil.example/x)" } }),
    JSON.stringify({ url, launcher: { ...launcher, color: { toString: 1 } } }),
    JSON.stringify({ url, launcher: { ...launcher, iconUrl: "https://evil.example/x.png" } }),
    JSON.stringify({ url, launcher: { ...launcher, iconUrl: "https://app.tuti.example.evil.example/x.png" } }),
    JSON.stringify({ url, launcher: { ...launcher, iconUrl: null } }),
  ]) {
    const page = loadWidget({ before: (page) => void page.stored.set("tuti:look:acme", kept) });
    expect(page.button, kept).toBeUndefined();
    await settled();
    expect(page.button!.accessibleName.label).toBe("Feedback");
  }
  const refuse = () => {
    throw new Error("denied");
  };
  for (const localStorage of [{ getItem: () => null, setItem: refuse, removeItem: refuse }, { getItem: refuse, setItem: refuse, removeItem: refuse }]) {
    const page = loadWidget({ latest: SAID, before: (page) => void (page.window.localStorage = localStorage) });
    await settled();
    expect(page.button!.accessibleName.label).toBe("Hilfe, new updates");
  }
});

test("clicked before the answer, the button drawn from the last look opens the panel in the visitor's language, which the answer leaves alone", async () => {
  const first = loadWidget({ latest: SAID, browserLanguages: ["de"] });
  await settled();
  const page = nextView(first, { latest: SAID });
  page.button!.click();
  const { frame } = page;
  expect(frame!.src).toBe("https://acme.tuti.example/de/widget");
  loaded(page);
  await settled();
  expect(page.frame).toBe(frame);
  expect([frame!.src, frame!.__tutiVisit, page.button!.getAttribute("aria-expanded")]).toEqual(["https://acme.tuti.example/de/widget", 1, "true"]);
});

test("the portal's own tag doesn't take the page's TutiSettings (the team's Custom code's): its launcher shows", async () => {
  const page = loadWidget({
    attributes: { "data-on-portal": "" },
    settings: { hideLauncher: true, display: "sidebar" },
    before: (page) => Object.assign(page.window, { location: { origin: "https://help.acme.example" } }),
  });
  await settled();
  expect(page.button).toBeDefined();
});

test("data-hide-launcher or TutiSettings.hideLauncher leaves the button out; Tuti.open() and Tuti.close() still work", async () => {
  for (const page of [loadWidget({ attributes: { "data-hide-launcher": "" } }), loadWidget({ settings: { hideLauncher: true } })]) {
    await settled();
    expect(page.button).toBeUndefined();
    // The panel takes the button's place.
    expect(page.panel.style.bottom).toBe("20px");
    const own = page.body.appendChild(new FakeElement("button", page));
    own.focus();
    page.Tuti.open();
    expect(page.panel.style.display).toBe("block");
    expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
    page.Tuti.close();
    expect(page.panel.style.display).toBe("none");
    // Focus goes back to the page's own button.
    expect(page.document.activeElement).toBe(own);
  }
});

test("on a page still loading, its panel and button go in once the page is parsed, after the page's own elements", async () => {
  const page = loadWidget({ motion: "reduced", before: (page) => Object.assign(page.document, { readyState: "loading" }) });
  const own = page.body.appendChild(new FakeElement("div", page));
  await settled();
  // Opened meanwhile, it opens once it's in the page: focus goes into it.
  page.Tuti.open();
  expect(page.body.children).toEqual([own]);
  Object.assign(page.document, { readyState: "interactive" });
  page.documentListeners.DOMContentLoaded?.forEach((listener) => listener({}));
  expect(page.body.children[0]).toBe(own);
  expect(page.panel.style.display).toBe("block");
  expect(page.document.activeElement).toBe(page.frame);
  expect(page.button).toBeDefined();

  // So does a help link clicked meanwhile; Escape then closes it, focus back on the link.
  const reloaded = loadWidget({ motion: "reduced", before: (page) => Object.assign(page.document, { readyState: "loading" }) });
  const help = reloaded.body.appendChild(new FakeElement("a", reloaded));
  help.setAttribute("data-tuti-article", "exporting-your-data");
  await settled();
  expect(help.click()).toBe(true);
  Object.assign(reloaded.document, { readyState: "interactive" });
  reloaded.documentListeners.DOMContentLoaded?.forEach((listener) => listener({}));
  expect(reloaded.panel.style.display).toBe("block");
  expect(reloaded.document.activeElement).toBe(reloaded.frame);
  reloaded.press("Escape");
  expect(reloaded.panel.style.display).toBe("none");
  expect(reloaded.document.activeElement).toBe(help);

  // Parsed but before DOMContentLoaded (the page's defer and module scripts running), its panel isn't in yet either.
  const parsed = loadWidget({ motion: "reduced", before: (page) => Object.assign(page.document, { readyState: "loading" }) });
  await settled();
  Object.assign(parsed.document, { readyState: "interactive" });
  parsed.Tuti.open();
  expect(parsed.panel).toBeUndefined();
  parsed.documentListeners.DOMContentLoaded?.forEach((listener) => listener({}));
  expect(parsed.panel.style.display).toBe("block");
  expect(parsed.document.activeElement).toBe(parsed.frame);
});

test("on a page still loading, one queued step that throws doesn't stop the rest: the panel still opens, and the error is reported", async () => {
  const page = loadWidget({
    motion: "reduced",
    before: (page) => {
      Object.assign(page.document, { readyState: "loading" });
      // Watching the page for inline mounts (queued between the panel and the open below) fails.
      page.window.MutationObserver = class {
        observe() {
          throw new Error("observe failed");
        }
      };
    },
  });
  await settled();
  page.Tuti.open();
  // Timers set from here on are kept, not run: the rethrow among them would fail the run.
  const later: (() => void)[] = [];
  const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void) => later.push(callback)) as unknown as typeof setTimeout);
  Object.assign(page.document, { readyState: "interactive" });
  try {
    page.documentListeners.DOMContentLoaded?.forEach((listener) => listener({}));
  } finally {
    timers.mockRestore();
  }
  expect(page.panel.style.display).toBe("block");
  expect(page.document.activeElement).toBe(page.frame);
  // Thrown again on its own, for the page's error reporting.
  const rethrow = later.find((callback) => {
    try {
      callback();
    } catch (error) {
      return (error as Error).message === "observe failed";
    }
    return false;
  });
  expect(rethrow).toBeDefined();
});

test("the portal's own tag (data-on-portal): the panel is the page's own address, and it says so when it asks for the settings", async () => {
  const page = loadWidget({ attributes: { "data-on-portal": "" }, before: (page) => Object.assign(page.window, { location: { origin: "https://help.acme.example" } }) });
  await settled();
  page.Tuti.open();
  expect(page.frame!.src).toBe("https://help.acme.example/widget");
  const latest = (page.window.fetch as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url)).find((url) => url.includes("/api/widget/latest"));
  expect(latest).toBe("https://app.tuti.example/api/widget/latest?project=acme&from=portal");
  // Any other site's tag: the portal's Tuti address, as before.
  const site = loadWidget({});
  await settled();
  site.Tuti.open();
  expect(site.frame!.src).toBe("https://acme.tuti.example/widget");
  expect((site.window.fetch as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url))).toContain("https://app.tuti.example/api/widget/latest?project=acme");
});

test("Tuti's own portal: the panel is its address on the app's domain, where the Tuti account is signed in; other projects' at their portal host", async () => {
  const own = { slug: "acme", url: "https://app.tuti.example/help" };
  const page = loadWidget({ own });
  page.Tuti.open({ tab: "messages" });
  expect(page.frame!.src).toBe("https://app.tuti.example/help/widget?tab=messages");
  const other = loadWidget({ own: { ...own, slug: "help" } });
  other.Tuti.open();
  expect(other.frame!.src).toBe("https://acme.tuti.example/widget");
});

test("Tuti.open({ entry }) opens an update by its slug, or by its number as before slugs; anything else opens the panel as it was", () => {
  const opened = (entry: unknown) => {
    const page = loadWidget({});
    page.Tuti.open({ entry });
    return page.frame!.src;
  };
  expect(opened("dark-mode")).toBe("https://acme.tuti.example/widget?tab=whats-new&entry=dark-mode");
  expect(opened(7)).toBe("https://acme.tuti.example/widget?tab=whats-new&entry=7");
  for (const entry of [0, 1.5, "", null]) {
    expect(opened(entry), String(entry)).toBe("https://acme.tuti.example/widget");
  }
});

test("the portal's own tag under a path of the team's site: the panel is under that path; anything but a path is ignored", async () => {
  const at = (value: string) => {
    const page = loadWidget({ attributes: { "data-on-portal": value }, before: (page) => Object.assign(page.window, { location: { origin: "https://acme.example" } }) });
    page.Tuti.open({ tab: "docs" });
    return page.frame!.src;
  };
  expect(at("/help")).toBe("https://acme.example/help/widget?tab=docs");
  expect(at("/help/center")).toBe("https://acme.example/help/center/widget?tab=docs");
  for (const value of ["help", "//evil.example", "/help/", "/Help", "/help?x=1"]) {
    expect(at(value)).toBe("https://acme.example/widget?tab=docs");
  }
});

test("Tuti.open({ ask }) opens the panel, and asks once its assistant says it's listening: the latest ask, with its turn", () => {
  const page = loadWidget({});
  const frameWindow = () => page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const asked = () => frameWindow().postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:ask");
  page.Tuti.open({ ask: "How do I invite people?" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  // Not listening yet (loaded, maybe, but not hydrated): it waits, the latest only.
  loaded(page);
  page.Tuti.open({ ask: "x".repeat(400) });
  page.Tuti.open({ ask: true, turn: { question: "Pricing?", answer: { id: "a1" } } });
  expect(asked()).toEqual([]);
  page.message(frameWindow(), { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget" });
  expect(asked()).toEqual([[{ type: "tuti:ask", ask: "", turn: { question: "Pricing?", answer: { id: "a1" } } }, "https://acme.tuti.example"]]);
  // A turn never comes with a question of its own: the question goes alone.
  page.Tuti.open({ ask: "Can I invite a guest?", turn: { question: "Pricing?", answer: { id: "a1" } } });
  expect(asked().at(-1)![0]).toEqual({ type: "tuti:ask", ask: "Can I invite a guest?", turn: null });
  // Listening: at once, where the panel is (no reload); true just opens the assistant; at most 300 characters.
  page.Tuti.open({ ask: true });
  page.Tuti.open({ ask: "y".repeat(400) });
  expect(asked().slice(2).map(([data]) => (data as { ask: string }).ask)).toEqual(["", "y".repeat(300)]);
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
});

test("an ask while the panel loads another page waits for that page to listen, not the one on its way out, even if it says so", () => {
  const page = loadWidget({});
  const frameWindow = () => page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const asked = () => frameWindow().postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:ask");
  page.Tuti.open({ article: "billing" });
  loaded(page);
  page.message(frameWindow(), { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget?tab=docs&article=billing" });
  page.Tuti.open({ article: "refunds" });
  page.Tuti.open({ ask: "How do refunds work?" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs&article=refunds");
  // The page on its way out, still saying it's listening.
  page.message(frameWindow(), { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget?tab=docs&article=billing" });
  expect(asked()).toEqual([]);
  // The new page, its address as the browser writes it (a default port).
  page.message(frameWindow(), { type: "tuti:ask-ready", href: "https://acme.tuti.example:443/widget?tab=docs&article=refunds" });
  expect(asked().map(([data]) => (data as { ask: string }).ask)).toEqual(["How do refunds work?"]);
});

test("an ask still waiting for the panel is dropped once it's closed, or opened for something else", () => {
  const page = loadWidget({});
  const frameWindow = () => page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const asked = () => frameWindow().postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:ask");
  page.Tuti.open({ ask: "How do I export?" });
  page.Tuti.close();
  page.Tuti.open({ ask: "And import?" });
  page.Tuti.open({ tab: "messages" });
  loaded(page);
  page.message(frameWindow(), { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget?tab=messages" });
  expect(asked()).toEqual([]);
});

test("a panel that went to another page itself (before it was ready, say) still takes asks once its new page listens", () => {
  const page = loadWidget({});
  const frameWindow = () => page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const asked = () => frameWindow().postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:ask");
  page.Tuti.open();
  loaded(page);
  // Its page goes, and another (a tab, the Help center's search) loads in its place, at an address of its own.
  page.message(frameWindow(), { type: "tuti:ask-ready", listening: false });
  page.Tuti.open({ ask: "How do I export?" });
  expect(asked()).toEqual([]);
  loaded(page);
  page.message(frameWindow(), { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget?tab=docs&q=export" });
  expect(asked().map(([data]) => (data as { ask: string }).ask)).toEqual(["How do I export?"]);
});

test("on a Tuti portal's page, another copy (the team's Custom code) gives way to the portal's own tag, whichever runs first", () => {
  const page = loadWidget({
    before: (page) => Object.assign(page.document, { querySelector: (selector: string) => (selector === "script[data-on-portal]" ? {} : null) }),
  });
  expect(page.window.Tuti).toBeUndefined();
  expect((page.window as { __tutiWidget?: boolean }).__tutiWidget).toBeUndefined();
});

test("Tuti.open({ tab }) opens the panel at that tab, Tuti.open() where it was; unknown tabs are reported", async () => {
  const page = loadWidget({});
  page.Tuti.open({ tab: "whats-new" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=whats-new");
  page.Tuti.open({ tab: "docs" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs");
  page.Tuti.open();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs");
  page.Tuti.open({ tab: "feedback" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=feedback");
  page.Tuti.open({ tab: "home" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  page.Tuti.open({ tab: "settings" });
  expect(error).toHaveBeenCalledWith("Tuti widget: tab is one of home, messages, docs, feedback or whats-new");
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  error.mockRestore();
});

test("Tuti.open({ article }) and data-tuti-article elements, also ones added later, open the panel at that article", async () => {
  const page = loadWidget({});
  page.Tuti.open({ article: "a b/c" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs&article=a%20b%2Fc");
  page.Tuti.close();

  // A help link added after the script ran, clicked on its icon: no navigation, the article opens.
  const help = page.body.appendChild(new FakeElement("a", page));
  help.setAttribute("data-tuti-article", "exporting-your-data");
  const icon = help.appendChild(new FakeElement("svg", page));
  expect(icon.click()).toBe(true);
  expect(page.panel.style.display).toBe("block");
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs&article=exporting-your-data");
  // Closing gives focus back to it.
  page.Tuti.close();
  expect(page.document.activeElement).toBe(help);

  // Other clicks are the page's own.
  expect(page.body.appendChild(new FakeElement("button", page)).click()).toBe(false);
  expect(page.panel.style.display).toBe("none");
  // So are a help link's clicks with a modifier key (new tab, new window, download) or that the page already handled.
  for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }]) {
    expect(help.click(init)).toBe(false);
  }
  help.click({ defaultPrevented: true });
  expect(page.panel.style.display).toBe("none");
});

test("Tuti.unseen() and Tuti.on('unseen') tell the page about an announcement this browser hasn't seen", async () => {
  const page = loadWidget({ latest: { latest: "2026-10-18T10:00:00.000Z", launcher: null } });
  const calls: boolean[] = [];
  page.Tuti.on("unseen", (unseen) => calls.push(unseen));
  expect(page.Tuti.unseen()).toBe(false);
  expect(calls).toEqual([]);
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  expect(calls).toEqual([true]);
  expect(page.button!.getAttribute("aria-label")).toBe("Feedback, new updates");
  // A callback added later hears the status straight away; a failing one doesn't stop the others.
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  page.Tuti.on("unseen", () => {
    throw new Error("page bug");
  });
  const late: boolean[] = [];
  page.Tuti.on("unseen", (unseen) => late.push(unseen));
  expect(late).toEqual([true]);
  error.mockRestore();
});

test("the panel saying it showed an older announcement doesn't hide a newer one", async () => {
  const page = loadWidget({ latest: { latest: "2026-10-18T10:00:00.000Z", launcher: null } });
  await settled();
  page.Tuti.open({ tab: "whats-new" });
  const seen = (at: string) =>
    page.windowListeners.message?.forEach((listener) =>
      listener({ source: (page.frame as unknown as { contentWindow?: unknown }).contentWindow, origin: "https://acme.tuti.example", data: { type: "tuti:seen", at } }),
    );
  // The panel was rendered before the newest announcement was published.
  seen("2026-10-17T10:00:00.000Z");
  expect(page.Tuti.unseen()).toBe(true);
  seen("2026-10-18T10:00:00.000Z");
  expect(page.Tuti.unseen()).toBe(false);
});

test("an announcement this browser has seen isn't unseen", async () => {
  const page = loadWidget({ latest: { latest: "2026-10-18T10:00:00.000Z", launcher: null } });
  (page.window.localStorage as { setItem(key: string, value: string): void }).setItem("tuti:seen:acme", "2026-10-18T10:00:00.000Z");
  const calls: boolean[] = [];
  page.Tuti.on("unseen", (unseen) => calls.push(unseen));
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
  expect(calls).toEqual([false]);
});

const token = () => Promise.resolve("sso-token");
const LATEST = { latest: "2026-10-18T10:00:00.000Z", launcher: null };

test("someone the page signs in who saw the announcement on another device doesn't see it as new here; this browser remembers", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: LATEST, seen: "2026-10-19T08:00:00.000Z", seenHere: "2026-10-01T00:00:00.000Z" });
  const calls: boolean[] = [];
  page.Tuti.on("unseen", (unseen) => calls.push(unseen));
  await settled();
  // Worked out once, with what they've seen anywhere: no dot that comes and goes.
  expect(calls).toEqual([false]);
  expect(page.Tuti.unseen()).toBe(false);
  expect(page.seenRequests).toEqual([
    ["https://app.tuti.example/api/widget/seen?project=acme", { headers: { authorization: "Bearer sso-token" } }],
  ]);
  // The later of the two times.
  expect(page.stored.get("tuti:seen:acme")).toBe("2026-10-19T08:00:00.000Z");
});

test("the later of this browser's time and the person's counts; without a newer one, it's still new", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: LATEST, seen: "2026-10-01T00:00:00.000Z", seenHere: "2026-10-05T00:00:00.000Z" });
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  expect(page.stored.get("tuti:seen:acme")).toBe("2026-10-05T00:00:00.000Z");
});

test("nobody signed in, or seen in this browser already: no request about the person", async () => {
  const anonymous = loadWidget({ latest: LATEST });
  const seenHere = loadWidget({ settings: { identify: token }, latest: LATEST, seenHere: "2026-10-18T10:00:00.000Z" });
  await settled();
  expect(anonymous.Tuti.unseen()).toBe(true);
  expect(seenHere.Tuti.unseen()).toBe(false);
  expect([...anonymous.seenRequests, ...seenHere.seenRequests]).toEqual([]);
});

test("if the person's time can't be read (no token, or the request fails), this browser's counts", async () => {
  const failed = loadWidget({ settings: { identify: token }, latest: LATEST, seen: "fail" });
  const noToken = loadWidget({ settings: { identify: () => null }, latest: LATEST, seen: "2026-10-19T08:00:00.000Z" });
  await settled();
  expect(failed.Tuti.unseen()).toBe(true);
  expect(noToken.Tuti.unseen()).toBe(true);
  expect(noToken.seenRequests).toEqual([]);
});

test("a private portal's latest announcement lights the dot for someone signed in who may read it, never for anyone else", async () => {
  const PRIVATE = { latest: null, launcher: null, private: true };
  const reader = loadWidget({ settings: { identify: token }, latest: PRIVATE, privateLatest: LATEST.latest });
  const refused = loadWidget({ settings: { identify: token }, latest: PRIVATE, privateLatest: null });
  const anonymous = loadWidget({ latest: PRIVATE });
  const seenHere = loadWidget({ settings: { identify: token }, latest: PRIVATE, privateLatest: LATEST.latest, seenHere: LATEST.latest });
  await settled();
  expect(reader.Tuti.unseen()).toBe(true);
  expect(refused.Tuti.unseen()).toBe(false);
  expect(anonymous.Tuti.unseen()).toBe(false);
  expect(anonymous.seenRequests).toEqual([]);
  expect(seenHere.Tuti.unseen()).toBe(false);
  // Signed in later (Tuti.identify), it's asked then.
  const later = loadWidget({ latest: PRIVATE, privateLatest: LATEST.latest });
  await settled();
  expect(later.Tuti.unseen()).toBe(false);
  later.Tuti.identify(token);
  await settled();
  expect(later.Tuti.unseen()).toBe(true);
  // Someone else signed in whose answer doesn't come: the announcement told to whoever was isn't theirs.
  reader.Tuti.identify(() => Promise.reject(new Error("no token")));
  await settled();
  expect(reader.Tuti.unseen()).toBe(false);
});

test("on a private portal, a slow answer for whoever the page signed in before doesn't light the dot for who's here now", async () => {
  let answerAda!: () => void;
  const adaAnswered = new Promise<void>((resolve) => (answerAda = resolve));
  // Ada may read the portal (her answer comes late); Bo may not.
  const page = loadWidget({
    settings: { identify: () => Promise.resolve("ada") },
    latest: { latest: null, launcher: null, private: true },
    privateLatest: async (bearer) => (bearer === "ada" ? (await adaAnswered, LATEST.latest) : null),
  });
  await settled();
  page.Tuti.identify(() => Promise.resolve("bo"));
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
  answerAda();
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
  // Bo's own next check: still nothing for him.
  page.Tuti.identify(() => Promise.resolve("bo"));
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
});

test("signed in after the status was worked out (Tuti.identify), it's checked again", async () => {
  const page = loadWidget({ latest: LATEST, seen: "2026-10-19T08:00:00.000Z" });
  const calls: boolean[] = [];
  page.Tuti.on("unseen", (unseen) => calls.push(unseen));
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  page.Tuti.identify(token);
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
  expect(calls).toEqual([true, false]);
});

test("when the panel shows the announcement, it's recorded for the person, so their other devices know", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: LATEST, seen: null });
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  page.Tuti.open({ tab: "whats-new" });
  page.seen("2026-10-18T10:00:00.000Z");
  expect(page.Tuti.unseen()).toBe(false);
  await settled();
  expect(page.seenRequests.at(-1)).toEqual([
    "https://app.tuti.example/api/widget/seen?project=acme",
    {
      method: "POST",
      headers: { authorization: "Bearer sso-token", "content-type": "application/json" },
      body: JSON.stringify({ at: "2026-10-18T10:00:00.000Z" }),
    },
  ]);
  // Not for visitors the page doesn't sign in.
  const anonymous = loadWidget({ latest: LATEST });
  await settled();
  anonymous.Tuti.open({ tab: "whats-new" });
  anonymous.seen("2026-10-18T10:00:00.000Z");
  await settled();
  expect(anonymous.seenRequests).toEqual([]);
});

/** The panel's window, and the script's answers to it about what had been seen before. */
function seenAnswers(page: FakePage) {
  const frameWindow = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  return { frameWindow, answers: () => frameWindow.postMessage.mock.calls.filter(([data]) => data.type === "tuti:seen-before").map(([data]) => data.seen) };
}

test("a panel that asks before the latest announcement has loaded hears this browser's time once it has, not nothing", async () => {
  const page = loadWidget({ latest: LATEST, seenHere: "2026-10-01T00:00:00.000Z" });
  page.Tuti.open({ tab: "whats-new" });
  const { frameWindow, answers } = seenAnswers(page);
  // Home only asks; What's new asks and has shown everything up to the latest announcement.
  page.message(frameWindow, { type: "tuti:seen", ask: true });
  page.message(frameWindow, { type: "tuti:seen", ask: true, at: LATEST.latest });
  expect(answers()).toEqual([]);
  await settled();
  // Both hear the dot's time from before the visit; then the visit counts, as when the panel only says so.
  expect(answers()).toEqual(["2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"]);
  expect(page.Tuti.unseen()).toBe(false);
  expect(page.stored.get("tuti:seen:acme")).toBe(LATEST.latest);
  page.message(frameWindow, { type: "tuti:seen", ask: true });
  await settled();
  expect(answers().at(-1)).toBe(LATEST.latest);
  // Another site's page asking hears nothing.
  page.message(frameWindow, { type: "tuti:seen", ask: true }, "https://evil.example");
  await settled();
  expect(answers()).toHaveLength(3);
});

test("a panel that asks while the person's time is being looked up hears it once it's back; if the lookup fails, this browser's", async () => {
  let answer = () => {};
  const page = loadWidget({
    settings: { identify: token },
    latest: LATEST,
    seen: "2026-10-10T00:00:00.000Z",
    seenAfter: new Promise<void>((resolve) => (answer = resolve)),
    seenHere: "2026-10-01T00:00:00.000Z",
  });
  await settled();
  page.Tuti.open({ tab: "whats-new" });
  const { frameWindow, answers } = seenAnswers(page);
  page.message(frameWindow, { type: "tuti:seen", ask: true, at: LATEST.latest });
  await settled();
  expect(answers()).toEqual([]);
  answer();
  await settled();
  await settled();
  expect(answers()).toEqual(["2026-10-10T00:00:00.000Z"]);
  expect(page.Tuti.unseen()).toBe(false);

  const failed = loadWidget({ settings: { identify: token }, latest: LATEST, seen: "fail", seenHere: "2026-10-01T00:00:00.000Z" });
  failed.Tuti.open({ tab: "whats-new" });
  const asked = seenAnswers(failed);
  failed.message(asked.frameWindow, { type: "tuti:seen", ask: true });
  await settled();
  await settled();
  expect(asked.answers()).toEqual(["2026-10-01T00:00:00.000Z"]);
});

test("by default the panel opens above the launcher; on a phone it's the whole screen, over the launcher; no drawer, no backdrop", async () => {
  const page = loadWidget({});
  await settled();
  page.button!.click();
  expect(page.panel.style).toMatchObject({ display: "block", top: "auto", right: "20px", bottom: "88px", borderRadius: "14px" });
  // Turned to a phone's width and back.
  page.resize(true);
  expect(page.panel.style).toMatchObject({ top: "0", left: "0", borderRadius: "0" });
  page.resize(false);
  expect(page.panel.style).toMatchObject({ top: "auto", right: "20px", left: "auto", borderRadius: "14px", paddingTop: "0" });
  expect(page.backdrop).toBeUndefined();
  expect(page.inlineFrames).toEqual([]);

  const phone = loadWidget({ narrow: true });
  await settled();
  phone.button!.click();
  expect(phone.panel.style).toMatchObject({ display: "block", top: "0", right: "0", bottom: "0", left: "0", borderRadius: "0", zIndex: "2147483001" });
  // Clear of the phone's status bar and home indicator, where the page runs under them.
  expect(phone.panel.style).toMatchObject({ boxSizing: "border-box", paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" });
  expect(phone.backdrop).toBeUndefined();
  // Marked while it's the whole screen (for the page's CSS), not as a card, nor once it's closed.
  expect(phone.panel.hasAttribute("data-covering")).toBe(true);
  phone.Tuti.close();
  expect(phone.panel.hasAttribute("data-covering")).toBe(false);
  page.button!.click();
  expect(page.panel.hasAttribute("data-covering")).toBe(false);
});

test("the panel widens, animated, while its page shows one item, and narrows as it goes; a phone's stays the whole screen", async () => {
  const page = loadWidget({ motion: "full", before: (page) => void inlineMount(page) });
  await settled();
  page.button!.click();
  const panel = () => page.frame!.contentWindow;
  expect(page.panel.style.width).toBe("min(400px, calc(100vw - 40px))");
  page.message(panel(), { type: "tuti:wide", wide: true });
  // Wider with a slight overshoot; narrower without one, quicker.
  expect(page.panel.style).toMatchObject({
    width: "min(560px, calc(100vw - 40px))",
    transition: "width 380ms cubic-bezier(0.34, 1.4, 0.64, 1), height 320ms cubic-bezier(0.32, 0.72, 0, 1)",
  });
  // As tall as the window allows, not 720px at most.
  expect(page.panel.style.height).toBe("max(min(360px, calc(100dvh - 112px)), calc(100dvh - 112px - var(--portal-header-height, 0px)))");
  // Only the floating panel's own page says so: an inline panel's article isn't the floating panel's.
  page.message(page.inlineFrames[0]!.contentWindow, { type: "tuti:wide", wide: false });
  expect(page.panel.style.width).toBe("min(560px, calc(100vw - 40px))");
  page.message(panel(), { type: "tuti:wide", wide: false });
  expect(page.panel.style).toMatchObject({
    width: "min(400px, calc(100vw - 40px))",
    transition: "width 280ms cubic-bezier(0.32, 0.72, 0, 1), height 320ms cubic-bezier(0.32, 0.72, 0, 1)",
  });
  expect(page.panel.style.height).toMatch(/^min\(720px, /);
  // Each time, the panel's page is told once its size has stopped changing (a change turned around included): what it
  // opens waits for that. At once when nothing's changing.
  const resized = () => (panel() as { postMessage: ReturnType<typeof vi.fn> }).postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:resized");
  expect(resized()).toEqual([[{ type: "tuti:resized" }, "https://acme.tuti.example"], [{ type: "tuti:resized" }, "https://acme.tuti.example"]]);
  let end = () => {};
  let turnAround = () => {};
  const growing = { transitionProperty: "width", finished: new Promise<void>((_, reject) => (turnAround = () => reject(new Error("cancelled")))) };
  const shrinking = { transitionProperty: "height", finished: new Promise<void>((resolve) => (end = resolve)) };
  let running: object[] = [growing, { animationName: "opening" }];
  page.panel.getAnimations = () => running;
  page.message(panel(), { type: "tuti:wide", wide: true });
  running = [shrinking];
  page.message(panel(), { type: "tuti:wide", wide: false });
  turnAround();
  await settled();
  expect(resized()).toHaveLength(2);
  running = [];
  end();
  await settled();
  expect(resized()).toHaveLength(4);

  const sidebar = loadWidget({ motion: "reduced", attributes: { "data-display": "sidebar" } });
  sidebar.Tuti.open();
  sidebar.message(sidebar.frame!.contentWindow, { type: "tuti:wide", wide: true });
  expect(sidebar.panel.style).toMatchObject({ width: "min(560px, 100vw)", transition: "" });

  const phone = loadWidget({ narrow: true });
  await settled();
  phone.button!.click();
  phone.message(phone.frame!.contentWindow, { type: "tuti:wide", wide: true });
  expect(phone.panel.style).toMatchObject({ top: "0", left: "0", width: "auto" });
});

test("data-display or TutiSettings.display picks the mode, the attribute first; an unknown one is reported and it's the launcher", async () => {
  const sidebar = (page: FakePage) => page.panel.style.top === "0";
  expect(sidebar(loadWidget({ attributes: { "data-display": "sidebar" } }))).toBe(true);
  expect(sidebar(loadWidget({ settings: { display: "sidebar" } }))).toBe(true);
  expect(sidebar(loadWidget({ attributes: { "data-display": "launcher" }, settings: { display: "sidebar" } }))).toBe(false);

  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const unknown = loadWidget({ attributes: { "data-display": "popup" } });
  expect(error).toHaveBeenCalledWith("Tuti widget: display is one of launcher, sidebar or inline");
  error.mockRestore();
  await settled();
  expect(sidebar(unknown)).toBe(false);
  expect(unknown.button!.accessibleName.label).toBe("Feedback");
});

test("the panel grows out of the launcher's corner as it opens, and shrinks back before it's hidden; turned around halfway, it goes back from where it is", async () => {
  const page = loadWidget({ motion: "full", latest: { latest: null, launcher: { position: "bottom-left" } } });
  await settled();
  expect(page.panel.style.transformOrigin).toBe("bottom left");
  page.button!.click();
  expect(page.panel.style.display).toBe("block");
  // The first time, its page is new: it waits for it, hidden, then grows in with it, focus in it.
  expect(page.panel.style.visibility).toBe("hidden");
  expect(page.animations).toEqual([]);
  expect(page.document.activeElement).not.toBe(page.frame);
  loaded(page);
  expect(page.panel.style.visibility).toBe("");
  expect(page.document.activeElement).toBe(page.frame);
  const [keyframes, options, opening] = page.animations[0]!;
  expect(keyframes).toEqual([{ opacity: 0, transform: "translateY(16px) scale(0.94)" }, { opacity: 1, transform: "none" }]);
  expect(options.duration).toBe(260);
  opening.onfinish!();

  // Closing: still there while it animates away, but closed (focus back on the button) and inert, then hidden.
  page.Tuti.close();
  const [away, , closing] = page.animations[1]!;
  expect(away).toEqual([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(16px) scale(0.94)" }]);
  expect(page.panel.style.display).toBe("block");
  expect(page.panel.hasAttribute("inert")).toBe(true);
  expect(page.button!.getAttribute("aria-expanded")).toBe("false");
  closing.onfinish!();
  expect(page.panel.style.display).toBe("none");

  // Opened, then closed and opened again before either finishes: the same animation turns around each time.
  page.Tuti.open();
  expect(page.panel.hasAttribute("inert")).toBe(false);
  page.Tuti.close();
  page.Tuti.open();
  expect(page.animations).toHaveLength(3);
  expect(page.animations[2]![2].reversed).toBe(2);
  page.animations[2]![2].onfinish!();
  expect(page.panel.style.display).toBe("block");
});

test("the panel waits half a second at most for a slow page, hidden, the page not covered meanwhile; closed before it shows, it's just hidden, and opened again it waits again", async () => {
  vi.useFakeTimers();
  try {
    const slow = loadWidget({ motion: "full" });
    slow.Tuti.open();
    vi.advanceTimersByTime(499);
    expect(slow.animations).toEqual([]);
    expect(slow.document.activeElement).not.toBe(slow.frame);
    vi.advanceTimersByTime(1);
    expect(slow.animations).toHaveLength(1);
    expect(slow.document.activeElement).toBe(slow.frame);
    expect(slow.panel.style.visibility).toBe("");
    // Its page loading later doesn't grow it in again.
    loaded(slow);
    expect(slow.animations).toHaveLength(1);

    const page = loadWidget({ motion: "full" });
    page.Tuti.open();
    page.Tuti.close();
    expect(page.panel.style.display).toBe("none");
    expect(page.panel.style.visibility).toBe("");
    expect(page.panel.hasAttribute("inert")).toBe(true);
    vi.advanceTimersByTime(500);
    expect(page.animations).toEqual([]);
    // Opened again before its page has loaded: it waits again, not growing in empty.
    page.Tuti.open();
    expect(page.panel.style.visibility).toBe("hidden");
    expect(page.animations).toEqual([]);
    loaded(page);
    expect(page.animations).toHaveLength(1);
    // Its page there, it grows in at once.
    page.Tuti.close();
    page.animations[0]![2].onfinish!();
    page.Tuti.open();
    expect(page.panel.style.visibility).toBe("");
    expect(page.animations).toHaveLength(2);

    // On a phone, the page isn't covered (out of reach) while the panel waits, nor a sidebar's backdrop shown.
    const phone = loadWidget({ motion: "full", narrow: true });
    const content = phone.body.appendChild(new FakeElement("main", phone));
    phone.Tuti.open();
    expect(content.hasAttribute("inert")).toBe(false);
    loaded(phone);
    expect(content.hasAttribute("inert")).toBe(true);
    const drawer = loadWidget({ motion: "full", narrow: true, attributes: { "data-display": "sidebar" } });
    drawer.Tuti.open();
    expect(drawer.backdrop!.style.display).toBe("none");
    loaded(drawer);
    expect(drawer.backdrop!.style.display).toBe("block");
  } finally {
    vi.useRealTimers();
  }
});

/** The visitor reaching for the launcher: `type` is pointerenter (a mouse), pointerdown (a touch) or focus (the keyboard). */
const reach = (page: FakePage, type: "pointerenter" | "pointerdown" | "focus") =>
  type === "focus" ? page.button!.focus() : page.button!.listeners[type]?.forEach((listener) => listener({}));

test("reaching for the launcher (pointer, touch or keyboard) loads the panel's page, still closed and told so, so the click shows it at once; nothing before", async () => {
  for (const type of ["pointerenter", "pointerdown", "focus"] as const) {
    const page = loadWidget({ motion: "full" });
    await settled();
    expect(page.frame).toBeUndefined();
    reach(page, type);
    const frame = page.frame!;
    expect(frame.src).toBe("https://acme.tuti.example/widget");
    reach(page, type);
    expect(page.panel.children.filter((child) => (child as FakeElement).tagName === "iframe")).toHaveLength(1);
    // Closed: not displayed, inert; its page hears it isn't shown (no replies seen), and its load takes no focus.
    expect(page.panel.style.display).toBe("none");
    expect(page.panel.hasAttribute("inert")).toBe(true);
    const window = (frame as unknown as { contentWindow: { postMessage: ReturnType<typeof vi.fn> } }).contentWindow;
    page.message(window, { type: "tuti:ready" });
    loaded(page);
    expect(window.postMessage).toHaveBeenCalledWith({ type: "tuti:shown", shown: false }, "https://acme.tuti.example");
    expect(page.document.activeElement).not.toBe(frame);
    expect(page.animations).toEqual([]);
    // The click: the same frame, grown in at once (no hold), shown and focused.
    page.button!.click();
    expect(page.frame).toBe(frame);
    expect(page.panel.style.visibility).not.toBe("hidden");
    expect(page.animations).toHaveLength(1);
    expect(window.postMessage).toHaveBeenLastCalledWith({ type: "tuti:shown", shown: true }, "https://acme.tuti.example");
    expect(page.document.activeElement).toBe(frame);
  }
});

test("a panel loaded by a reach but never opened goes where it's opened for, held till that page loads; and moves to the widget's language once it's known", async () => {
  const page = loadWidget({ motion: "full" });
  await settled();
  reach(page, "pointerenter");
  loaded(page);
  page.Tuti.open({ tab: "docs" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs");
  expect(page.panel.style.visibility).toBe("hidden");
  loaded(page);
  expect(page.panel.style.visibility).not.toBe("hidden");

  // Its page loaded before the token said the person's language: unseen, it moves there, and that page asks for the token.
  const german = tokenWith({ sub: "u1", locale: "de" });
  const later = loadWidget({ settings: { identify: () => german }, latest: LANGUAGES, browserLanguages: ["en"] });
  await settled();
  reach(later, "focus");
  loaded(later);
  later.message(later.frame!.contentWindow, { type: "tuti:ready" });
  await settled();
  expect(later.frame!.src).toBe("https://acme.tuti.example/de/widget");
});

test("a sidebar slides in from its edge; with less motion asked for, the panel just appears and goes", async () => {
  const sidebar = loadWidget({ motion: "full", attributes: { "data-display": "sidebar" } });
  sidebar.Tuti.open();
  loaded(sidebar);
  expect(sidebar.animations[0]![0]).toEqual([{ transform: "translateX(100%)" }, { transform: "none" }]);

  const calm = loadWidget({ motion: "reduced" });
  calm.Tuti.open();
  expect(calm.panel.style.display).toBe("block");
  calm.Tuti.close();
  expect(calm.panel.style.display).toBe("none");
  expect(calm.animations).toEqual([]);

  // Asked for while the page is open: from then on.
  const page = loadWidget({ motion: "full" });
  page.mediaLists.find((list) => (list as { media?: string }).media === "(prefers-reduced-motion: reduce)")!.matches = true;
  page.Tuti.open();
  expect(page.animations).toEqual([]);
});

test("sidebar: a full-height drawer on the launcher's side; Escape closes it and focus goes back to the button", async () => {
  const page = loadWidget({ attributes: { "data-display": "sidebar" } });
  await settled();
  const button = page.button!;
  expect(page.panel.style).toMatchObject({ display: "none", top: "0", bottom: "0", right: "0", width: "min(400px, 100vw)" });
  // Over the launcher, which sits in the same corner.
  expect(Number(page.panel.style.zIndex)).toBeGreaterThan(Number(button.style.zIndex));
  button.focus();
  button.click();
  expect(page.panel.style.display).toBe("block");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(page.document.activeElement).toBe(page.frame);
  // Wide screen: the page stays usable beside it.
  expect(page.backdrop!.style.display).toBe("none");
  page.press("Escape");
  expect(page.panel.style.display).toBe("none");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(page.document.activeElement).toBe(button);

  // On the left with a bottom-left launcher.
  const left = loadWidget({ attributes: { "data-display": "sidebar" }, latest: { latest: null, launcher: { position: "bottom-left" } } });
  await settled();
  expect(left.panel.style).toMatchObject({ left: "0", right: "auto" });
});

test("sidebar on a narrow screen: a backdrop that closes the drawer, also after the screen changes", async () => {
  const page = loadWidget({ attributes: { "data-display": "sidebar" }, narrow: true });
  await settled();
  const button = page.button!;
  button.click();
  expect(page.backdrop!.style.display).toBe("block");
  // Under the drawer, over the page.
  expect(page.body.children.indexOf(page.backdrop)).toBeLessThan(page.body.children.indexOf(page.panel));
  page.backdrop!.click();
  expect(page.panel.style.display).toBe("none");
  expect(page.backdrop!.style.display).toBe("none");
  expect(page.document.activeElement).toBe(button);

  // Turned to landscape while open, and back.
  page.Tuti.open();
  page.resize(false);
  expect(page.backdrop!.style.display).toBe("none");
  page.resize(true);
  expect(page.backdrop!.style.display).toBe("block");
  // A closed drawer leaves no backdrop behind.
  page.Tuti.close();
  page.resize(false);
  page.resize(true);
  expect(page.backdrop!.style.display).toBe("none");
});

/** A data-tuti-inline element on the page, naming `tab` (empty: the default), with other `attributes`. */
function inlineMount(page: FakePage, tab = "", attributes: Record<string, string> = {}) {
  const element = page.body.appendChild(new FakeElement("div", page));
  element.setAttribute("data-tuti-inline", tab);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

const DARK_PANEL = "oklch(0.185 0.01 158.9)";
const LIGHT_PANEL = "oklch(0.994 0.007 88.6)";

test("data-theme or TutiSettings.theme picks light or dark for the button and every panel, whose frames carry it in their names; auto or an unknown one is the visitor's", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  // The visitor's device is light (the fake page's matchMedia): dark is the site's pick.
  const dark = loadWidget({ attributes: { "data-theme": "dark" }, before: (page) => inlineMount(page, "docs") });
  await settled();
  expect(dark.panel.style.background).toBe(DARK_PANEL);
  // Its edge, a faint ring in the mode's ink, shows on a page of the panel's own colour.
  expect(dark.panel.style.boxShadow).toMatch(/^0 0 0 1px rgba\(255, 255, 255, 0\.1\), /);
  expect(dark.button!.style.color).toBe("oklch(0.221 0.048 151.7)");
  expect(dark.inlineFrames.map((frame) => frame.name)).toEqual(["tuti-inline:dark"]);
  dark.Tuti.open();
  expect(dark.frame!.name).toBe("tuti-panel:dark");

  // The attribute wins over TutiSettings.
  const light = loadWidget({ settings: { theme: "light" } });
  light.Tuti.open();
  expect(light.frame!.name).toBe("tuti-panel:light");
  expect(light.panel.style.boxShadow).toMatch(/^0 0 0 1px rgba\(0, 0, 0, 0\.08\), /);
  expect(loadWidget({ attributes: { "data-theme": "light" }, settings: { theme: "dark" } }).panel.style.background).toBe(LIGHT_PANEL);

  // Auto, the default, adds no theme to the frames' names; an unknown theme is reported, and it's auto.
  for (const theme of ["auto", "purple"]) {
    const page = loadWidget({ attributes: { "data-theme": theme }, before: (page) => inlineMount(page) });
    await settled();
    expect(page.inlineFrames.map((frame) => frame.name)).toEqual(["tuti-inline"]);
    page.Tuti.open();
    expect(page.frame!.name).toBe("tuti-panel");
    expect(page.panel.style.background).toBe(LIGHT_PANEL);
  }
  expect(error).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledWith("Tuti widget: theme is one of auto, light or dark");
  error.mockRestore();
});

test("auto is the project's colour scheme (Customize → Branding) for the button and panel; the site's pick wins over it", async () => {
  // The visitor's device is light.
  const dark = loadWidget({ latest: { latest: null, launcher: null, colorScheme: "dark" } });
  await settled();
  expect(dark.panel.style.background).toBe(DARK_PANEL);
  expect(dark.button!.style).toMatchObject({ background: "oklch(0.759 0.168 154.6)", color: "oklch(0.221 0.048 151.7)" });
  // The panel's page reads the scheme itself: its frame's name has no theme.
  dark.Tuti.open();
  expect(dark.frame!.name).toBe("tuti-panel");

  const picked = loadWidget({ attributes: { "data-theme": "light" }, latest: { latest: null, launcher: null, colorScheme: "dark" } });
  await settled();
  expect(picked.panel.style.background).toBe(LIGHT_PANEL);
  // "system", or anything else, is the visitor's.
  for (const colorScheme of ["system", "purple"]) {
    const page = loadWidget({ latest: { latest: null, launcher: null, colorScheme } });
    await settled();
    expect(page.panel.style.background).toBe(LIGHT_PANEL);
  }
  // The team's own launcher colour stays in either mode.
  const own = loadWidget({ latest: { latest: null, launcher: { label: "Help", color: "#5b21b6", textColor: "#ffffff" }, colorScheme: "dark" } });
  await settled();
  expect(own.button!.style).toMatchObject({ background: "#5b21b6", color: "#ffffff" });
  own.Tuti.setTheme("light");
  expect(own.button!.style).toMatchObject({ background: "#5b21b6", color: "#ffffff" });
});

test("Tuti.setTheme changes the button and tells every panel now, and again when one that was loading asks", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const page = loadWidget({ latest: { latest: null, launcher: null, colorScheme: "dark" }, before: (page) => inlineMount(page, "docs") });
  await settled();
  page.Tuti.open();
  const floating = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const inline = page.inlineFrames[0]!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const themes = (panel: typeof floating) => panel.postMessage.mock.calls.filter(([data]) => data.type === "tuti:widget-theme");
  // Until the site changes it, a panel's name says it all: asking gets nothing.
  page.message(floating, { type: "tuti:widget-theme-ask" });
  expect(themes(floating)).toEqual([]);

  page.Tuti.setTheme("light");
  expect(page.panel.style.background).toBe(LIGHT_PANEL);
  expect(page.button!.style.color).toBe("#fff");
  for (const panel of [floating, inline]) expect(themes(panel)).toEqual([[{ type: "tuti:widget-theme", theme: "light" }, "https://acme.tuti.example"]]);

  // Auto: back to the project's scheme.
  page.Tuti.setTheme("auto");
  expect(page.panel.style.background).toBe(DARK_PANEL);
  expect(themes(floating).at(-1)).toEqual([{ type: "tuti:widget-theme", theme: "auto" }, "https://acme.tuti.example"]);

  // A panel whose page was still loading hears it again when it asks (any page of it, signing in or not).
  page.Tuti.setTheme("light");
  floating.postMessage.mockClear();
  page.message(floating, { type: "tuti:widget-theme-ask" });
  expect(floating.postMessage.mock.calls).toEqual([[{ type: "tuti:widget-theme", theme: "light" }, "https://acme.tuti.example"]]);

  // Anything else is reported and changes nothing: the button, the panels, or the names of frames made later.
  page.Tuti.setTheme("dark");
  floating.postMessage.mockClear();
  page.Tuti.setTheme("purple");
  expect(error).toHaveBeenCalledWith("Tuti widget: theme is one of auto, light or dark");
  expect(page.panel.style.background).toBe(DARK_PANEL);
  expect(page.button!.style.color).toBe("oklch(0.221 0.048 151.7)");
  expect(themes(floating)).toEqual([]);
  inlineMount(page);
  page.mutated();
  expect(page.inlineFrames[1]!.name).toBe("tuti-inline:dark");
  error.mockRestore();
});

test("panels made after Tuti.setTheme carry its theme in their frames' names, so their first page paints in it", async () => {
  const page = loadWidget({ attributes: { "data-theme": "dark" } });
  await settled();
  page.Tuti.setTheme("light");
  page.Tuti.open();
  inlineMount(page, "docs");
  page.mutated();
  expect([page.frame!.name, page.inlineFrames[0]!.name]).toEqual(["tuti-panel:light", "tuti-inline:light"]);
  // Auto: none (the project's colour scheme, which the page reads itself).
  page.Tuti.setTheme("auto");
  inlineMount(page);
  page.mutated();
  expect(page.inlineFrames[1]!.name).toBe("tuti-inline");
});

test("inline: each data-tuti-inline element gets its own panel, at the tab it names, without a close button", async () => {
  const page = loadWidget({
    attributes: { "data-display": "inline" },
    before: (page) => {
      inlineMount(page);
      inlineMount(page, "docs");
      // The page's own data-tab (its own tabs, say) is none of the widget's business.
      inlineMount(page, "", { "data-tab": "whats-new" });
    },
  });
  await settled();
  // No launcher in inline mode.
  expect(page.button).toBeUndefined();
  expect(page.inlineFrames.map((frame) => frame.src)).toEqual([
    "https://acme.tuti.example/widget?display=inline",
    "https://acme.tuti.example/widget?tab=docs&display=inline",
    "https://acme.tuti.example/widget?display=inline",
  ]);
  for (const frame of page.inlineFrames) {
    expect(frame).toMatchObject({ tagName: "iframe", name: "tuti-inline", title: "Feedback" });
    expect(frame.getAttribute("allow")).toBe("display-capture; clipboard-write");
    expect(frame.style).toMatchObject({ width: "100%", height: "100%", minHeight: "500px", border: "0" });
  }
  // The floating panel is still there for Tuti.open().
  page.Tuti.open({ tab: "whats-new" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=whats-new");
  expect(page.inlineFrames).toHaveLength(3);
});

test("inline mounts work in every mode, also ones added later, each mounted once; an unknown tab is reported, and it's the default", async () => {
  const page = loadWidget({ before: (page) => void inlineMount(page, "whats-new") });
  await settled();
  expect(page.button!.accessibleName.label).toBe("Feedback");
  expect(page.inlineFrames.map((frame) => frame.src)).toEqual(["https://acme.tuti.example/widget?tab=whats-new&display=inline"]);

  // A single-page app shows one later.
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  inlineMount(page, "settings");
  page.mutated();
  page.mutated();
  expect(error).toHaveBeenCalledWith("Tuti widget: tab is one of home, messages, docs, feedback or whats-new");
  error.mockRestore();
  expect(page.inlineFrames.map((frame) => frame.src)).toEqual([
    "https://acme.tuti.example/widget?tab=whats-new&display=inline",
    "https://acme.tuti.example/widget?display=inline",
  ]);
});

test("inline panels get sign-in tokens and say what's been seen; they can't close the floating panel", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: LATEST, before: (page) => void inlineMount(page) });
  await settled();
  const inline = page.inlineFrames[0]!;
  const frameWindow = inline.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(frameWindow, { type: "tuti:ready" });
  await settled();
  expect(frameWindow.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: "sso-token" }, "https://acme.tuti.example");

  // Only from the portal's origin, and only from the script's own frames.
  page.message(frameWindow, { type: "tuti:seen", at: LATEST.latest }, "https://evil.example");
  page.message({ postMessage: vi.fn() }, { type: "tuti:seen", at: LATEST.latest });
  expect(page.Tuti.unseen()).toBe(true);
  page.message(frameWindow, { type: "tuti:seen", at: LATEST.latest });
  expect(page.Tuti.unseen()).toBe(false);

  page.Tuti.open();
  page.message(frameWindow, "tuti:close");
  expect(page.panel.style.display).toBe("block");
  page.message(page.frame!.contentWindow, "tuti:close");
  expect(page.panel.style.display).toBe("none");

  // One the page has removed is forgotten.
  const mount = inline.parent!;
  page.body.children.splice(page.body.children.indexOf(mount), 1);
  mount.parent = null;
  page.mutated();
  frameWindow.postMessage.mockClear();
  page.message(frameWindow, { type: "tuti:ready" });
  await settled();
  expect(frameWindow.postMessage).not.toHaveBeenCalled();
});

test("asked twice, a panel gets only the newest token: an older one the page's app answers later (someone signed in before) is dropped", async () => {
  // The page's app answers each request when the test says.
  const answers: ((token: string) => void)[] = [];
  const identify = () => new Promise<string>((resolve) => answers.push(resolve));
  const page = loadWidget({ settings: { identify }, latest: LATEST, before: (page) => void inlineMount(page) });
  await settled();
  // The script's own (what's been seen elsewhere), then the panel's two.
  const frameWindow = page.inlineFrames[0]!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(frameWindow, { type: "tuti:ready" });
  page.message(frameWindow, { type: "tuti:ready" });
  await settled();
  expect(answers).toHaveLength(3);
  // Each ask says it's asking the app, before any answer.
  expect(frameWindow.postMessage.mock.calls).toEqual([
    [{ type: "tuti:identify", asking: true }, "https://acme.tuti.example"],
    [{ type: "tuti:identify", asking: true }, "https://acme.tuti.example"],
  ]);
  answers[0]!("token-for-sam");
  answers[2]!("token-for-kim");
  await settled();
  answers[1]!("token-for-sam");
  await settled();
  expect(handedTo(frameWindow)).toEqual([{ type: "tuti:identify", token: "token-for-kim" }]);
});

test("an inline mount the page removes and puts back (tab panels, keep-alive views) keeps its panel, which still gets tokens and says what's been seen", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: LATEST, before: (page) => void inlineMount(page) });
  await settled();
  const mount = page.body.children[0] as FakeElement;
  const inline = page.inlineFrames[0]!;
  const frameWindow = inline.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.body.children.splice(0, 1);
  mount.parent = null;
  page.mutated();
  page.body.appendChild(mount);
  page.mutated();
  // Still the one panel, not a second.
  expect(page.inlineFrames).toEqual([inline]);

  page.message(frameWindow, { type: "tuti:ready" });
  await settled();
  expect(frameWindow.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: "sso-token" }, "https://acme.tuti.example");
  expect(page.Tuti.unseen()).toBe(true);
  page.message(frameWindow, { type: "tuti:seen", at: LATEST.latest });
  expect(page.Tuti.unseen()).toBe(false);
});

test("a part the team turned off lights no dot on the launcher, but still counts for the page, which may open it itself", async () => {
  const announced = loadWidget({ latest: { latest: "2026-10-18T10:00:00.000Z", launcher: null, hidden: ["whatsNew"] } });
  await settled();
  expect(announced.Tuti.unseen()).toBe(true);
  expect(announced.button!.getAttribute("aria-label")).toBe("Feedback");
  const written = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, inbox: true, hidden: ["messages"] }, messages: 2 });
  await settled();
  expect(written.Tuti.unseen()).toBe(true);
  expect(written.button!.getAttribute("aria-label")).toBe("Feedback");
  // Another part that's still on lights it.
  const both = loadWidget({ latest: { latest: "2026-10-18T10:00:00.000Z", launcher: null, hidden: ["messages"] } });
  await settled();
  expect(both.button!.getAttribute("aria-label")).toBe("Feedback, new updates");
  // A private portal's announcement, told to a reader the page signs in: the same.
  const told = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, private: true, hidden: ["whatsNew"] }, privateLatest: LATEST.latest });
  await settled();
  expect(told.Tuti.unseen()).toBe(true);
  expect(told.button!.getAttribute("aria-label")).toBe("Feedback");
});

test("with the support inbox on, the team's unseen messages to whoever the page signs in show the dot, until the panel says they're seen", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, inbox: true }, messages: 2 });
  await settled();
  expect(page.seenRequests).toHaveLength(1);
  expect(page.Tuti.unseen()).toBe(true);
  expect(page.button!.getAttribute("aria-label")).toBe("Feedback, new updates");

  page.Tuti.open({ tab: "messages" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=messages");
  const frameWindow = (page.frame as unknown as { contentWindow: unknown }).contentWindow;
  page.message(frameWindow, { type: "tuti:unseen-messages", count: 1 });
  expect(page.Tuti.unseen()).toBe(true);
  page.message(frameWindow, { type: "tuti:unseen-messages", count: 0 });
  expect(page.Tuti.unseen()).toBe(false);

  // With it off, nobody's asked about.
  const off = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null }, messages: 2 });
  await settled();
  expect(off.seenRequests).toEqual([]);
  expect(off.Tuti.unseen()).toBe(false);
});

test("when the page signs them out (Tuti.identify with no token), the team's unseen messages to them stop showing", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, inbox: true }, messages: 2 });
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  page.Tuti.identify(() => null);
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
});

test("Tuti.identify again: the team's messages counted for whoever was before stop showing at once, not once the new token's read", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, inbox: true }, messages: 0 });
  await settled();
  page.Tuti.open();
  page.message((page.frame as unknown as { contentWindow: unknown }).contentWindow, { type: "tuti:unseen-messages", count: 3 });
  expect(page.Tuti.unseen()).toBe(true);
  page.Tuti.identify(() => new Promise<string>(() => {}));
  expect(page.Tuti.unseen()).toBe(false);
});

test("Tuti.identify after a panel reported messages the script didn't know the inbox had: the new person's are read", async () => {
  // The inbox flag was read before the team turned it on.
  const page = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, inbox: false }, messages: 2 });
  await settled();
  page.Tuti.open();
  page.message((page.frame as unknown as { contentWindow: unknown }).contentWindow, { type: "tuti:unseen-messages", count: 3 });
  page.Tuti.identify(token);
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
});

test("the floating panel hears when it's closed and opened again, so a hidden one doesn't count replies as seen", async () => {
  const page = loadWidget({});
  await settled();
  page.Tuti.open({ tab: "messages" });
  const panel = (page.frame as unknown as { contentWindow: { postMessage: ReturnType<typeof vi.fn> } }).contentWindow;
  page.Tuti.close();
  expect(panel.postMessage).toHaveBeenLastCalledWith({ type: "tuti:shown", shown: false }, "https://acme.tuti.example");
  page.Tuti.open();
  expect(panel.postMessage).toHaveBeenLastCalledWith({ type: "tuti:shown", shown: true }, "https://acme.tuti.example");
});

test("a floating panel closed while it loaded hears so once it's ready, so it doesn't stay online or see replies", async () => {
  const page = loadWidget({});
  await settled();
  page.Tuti.open({ tab: "messages" });
  const panel = (page.frame as unknown as { contentWindow: { postMessage: ReturnType<typeof vi.fn> } }).contentWindow;
  page.Tuti.close();
  panel.postMessage.mockClear();
  page.message(panel, { type: "tuti:ready" });
  expect(panel.postMessage).toHaveBeenCalledWith({ type: "tuti:shown", shown: false }, "https://acme.tuti.example");
});

test("focus goes into a panel held while its page loads as it shows, unless the visitor has put it elsewhere meanwhile", async () => {
  const page = loadWidget({ motion: "full" });
  const search = page.body.appendChild(new FakeElement("input", page));
  await settled();
  page.Tuti.open({ tab: "messages" });
  search.focus();
  loaded(page);
  expect(page.document.activeElement).toBe(search);
});

test("a panel held hidden while its page loads isn't shown to it until it appears, so it doesn't see replies the visitor can't", async () => {
  const page = loadWidget({ motion: "full" });
  await settled();
  page.Tuti.open({ tab: "messages" });
  const panel = (page.frame as unknown as { contentWindow: { postMessage: ReturnType<typeof vi.fn> } }).contentWindow;
  const shown = () => panel.postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:shown").map(([data]) => (data as { shown: boolean }).shown);
  expect(shown()).toEqual([]);
  // Ready (hydrated) before its load event: not shown yet.
  page.message(panel, { type: "tuti:ready" });
  expect(shown()).toEqual([false]);
  loaded(page);
  expect(shown()).toEqual([false, true]);
});

test("a slow answer from the server doesn't bring back a count the open panel has since cleared", async () => {
  let answer!: () => void;
  const page = loadWidget({
    settings: { identify: token },
    latest: { latest: null, launcher: null, inbox: true },
    messages: 1,
    seenAfter: new Promise<void>((resolve) => (answer = resolve)),
  });
  await settled();
  page.Tuti.open({ tab: "messages" });
  // The panel showed the reply (so it's seen) before the server's count, asked for earlier, arrives.
  page.message((page.frame as unknown as { contentWindow: unknown }).contentWindow, { type: "tuti:unseen-messages", count: 0 });
  answer();
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
});

test("a page that signs nobody in says so, so the panel doesn't wait for a token before someone writes as a visitor", async () => {
  for (const settings of [undefined, { identify: () => null }, { identify: () => Promise.reject(new Error("Not signed in")) }]) {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const page = loadWidget({ settings, latest: LATEST, before: (page) => void inlineMount(page) });
    await settled();
    const frameWindow = page.inlineFrames[0]!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
    page.message(frameWindow, { type: "tuti:ready" });
    await settled();
    expect(frameWindow.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: null }, "https://acme.tuti.example");
    error.mockRestore();
  }
});

test("Tuti.identify with someone else hands the new token to panels already open, so none keeps the previous person's", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: LATEST, before: (page) => void inlineMount(page) });
  await settled();
  page.Tuti.open();
  const floating = (page.frame as unknown as { contentWindow: { postMessage: ReturnType<typeof vi.fn> } }).contentWindow;
  const inline = page.inlineFrames[0]!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.Tuti.identify(() => Promise.resolve("someone-else"));
  await settled();
  for (const panel of [floating, inline]) {
    expect(panel.postMessage).toHaveBeenLastCalledWith({ type: "tuti:identify", token: "someone-else" }, "https://acme.tuti.example");
  }
});

test("when the page's new identify gives no token or fails, open panels hear nobody's signed in", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const page = loadWidget({ settings: { identify: token }, latest: LATEST });
  await settled();
  page.Tuti.open();
  const panel = (page.frame as unknown as { contentWindow: { postMessage: ReturnType<typeof vi.fn> } }).contentWindow;
  for (const identify of [() => Promise.resolve(""), () => Promise.reject(new Error("Signed out"))]) {
    page.Tuti.identify(identify);
    await settled();
    expect(panel.postMessage).toHaveBeenLastCalledWith({ type: "tuti:identify", token: null }, "https://acme.tuti.example");
  }
  error.mockRestore();
});

test("on a phone, until the panel's page is up with its own Close, the loader's Close is there, so a page that never comes can still be closed", async () => {
  const page = loadWidget({ narrow: true });
  await settled();
  page.button!.click();
  const standIn = page.panel.children.find((child) => child instanceof FakeElement && child.getAttribute("aria-label") === "Close") as FakeElement;
  expect(standIn.style.display).toBe("flex");
  // The page failed (offline, an error): its Close closes the panel.
  standIn.click();
  expect(page.panel.hasAttribute("inert")).toBe(true);
  // Up, with its own Close: the loader's goes.
  page.button!.click();
  page.message(page.frame!.contentWindow, "tuti:closable");
  expect(standIn.style.display).toBe("none");
  // Its page goes away (a tab loading as a new page, which may fail): back until the next says it's up.
  page.message(page.frame!.contentWindow, { type: "tuti:closable", closable: false });
  expect(standIn.style.display).toBe("flex");
  page.message(page.frame!.contentWindow, "tuti:closable");
  expect(standIn.style.display).toBe("none");
  // Wide screens never show it.
  page.resize(false);
  expect(standIn.style.display).toBe("none");
});

test("on a phone the open panel is the whole screen, so the page under it is out of reach (Tab, screen readers) until it closes", async () => {
  const page = loadWidget({ narrow: true });
  const content = page.body.appendChild(new FakeElement("main", page));
  // Something the page made inert itself stays so.
  const own = page.body.appendChild(new FakeElement("aside", page));
  own.setAttribute("inert", "");
  await settled();
  page.button!.click();
  expect(content.hasAttribute("inert")).toBe(true);
  expect(page.button!.hasAttribute("inert")).toBe(true);
  expect(page.panel.hasAttribute("inert")).toBe(false);
  page.press("Escape");
  expect(content.hasAttribute("inert")).toBe(false);
  expect(own.hasAttribute("inert")).toBe(true);
  // Turned wide while open: back in reach.
  page.button!.click();
  page.resize(false);
  expect(content.hasAttribute("inert")).toBe(false);
});

test("on a phone, what the page adds while the panel covers it (the button, once it's set up) is out of reach too", async () => {
  const page = loadWidget({ narrow: true });
  page.Tuti.open();
  const late = page.body.appendChild(new FakeElement("div", page));
  page.mutated();
  expect(late.hasAttribute("inert")).toBe(true);
  page.Tuti.close();
  expect(late.hasAttribute("inert")).toBe(false);
});

test("on a phone, a page with a modal open (help opened from inside it) isn't covered: the modal stays usable", async () => {
  const page = loadWidget({ narrow: true });
  const app = page.body.appendChild(new FakeElement("div", page));
  const dialog = app.appendChild(new FakeElement("div", page)) as FakeElement & { checkVisibility?: () => boolean };
  dialog.setAttribute("aria-modal", "true");
  // Closed, kept in the markup: the page is covered as usual.
  dialog.checkVisibility = () => false;
  page.Tuti.open();
  expect(app.hasAttribute("inert")).toBe(true);
  page.Tuti.close();
  // Showing: left as it is.
  dialog.checkVisibility = () => true;
  page.Tuti.open();
  expect(app.hasAttribute("inert")).toBe(false);
  // Closed in place while the panel's open (no element added or taken away): covered then. The loader
  // hears of it: it watches the attributes a modal is opened and closed by.
  expect(page.watching.some((options) => ["aria-modal", "open"].every((name) => options.attributeFilter?.includes(name)))).toBe(true);
  dialog.setAttribute("aria-modal", "false");
  page.mutated();
  expect(app.hasAttribute("inert")).toBe(true);
});

test("on a phone, a modal the page opens once the panel covers it closes the panel: the page and the modal are left usable, focus where the modal put it", async () => {
  const page = loadWidget({ narrow: true });
  const app = page.body.appendChild(new FakeElement("div", page));
  page.Tuti.open();
  expect(app.hasAttribute("inert")).toBe(true);
  // A popup of the page's (on a timer, say) traps focus and taps: under the panel, neither could be closed.
  const popup = page.body.appendChild(new FakeElement("div", page));
  popup.setAttribute("aria-modal", "true");
  popup.focus();
  page.mutated();
  // Closed: the panel is out of reach.
  expect(page.panel.hasAttribute("inert")).toBe(true);
  expect(app.hasAttribute("inert")).toBe(false);
  expect(popup.hasAttribute("inert")).toBe(false);
  expect(page.document.activeElement).toBe(popup);
});

test("on a phone, a page's modal counts as showing only when it is: not faded out, nor without a box where the browser can't say", async () => {
  type Modal = FakeElement & { checkVisibility?: (options?: { visibilityProperty?: boolean; opacityProperty?: boolean }) => boolean; getClientRects?: () => unknown[] };
  // Faded out (visibility: hidden, opacity 0): shown to a plain checkVisibility(), not with its options.
  const faded = loadWidget({ narrow: true });
  const app = faded.body.appendChild(new FakeElement("div", faded));
  const dialog = app.appendChild(new FakeElement("div", faded)) as Modal;
  dialog.setAttribute("aria-modal", "true");
  dialog.checkVisibility = (options) => !(options?.visibilityProperty && options.opacityProperty);
  faded.Tuti.open();
  expect(app.hasAttribute("inert")).toBe(true);
  // A browser without checkVisibility (Safari before 17.4): one with no box (hidden) isn't showing.
  const older = loadWidget({ narrow: true });
  const page = older.body.appendChild(new FakeElement("div", older));
  const kept = page.appendChild(new FakeElement("div", older)) as Modal;
  kept.setAttribute("aria-modal", "true");
  kept.getClientRects = () => [];
  older.Tuti.open();
  expect(page.hasAttribute("inert")).toBe(true);
  // Nor one that has a box but has faded out (opacity 0).
  const fadedOut = loadWidget({ narrow: true });
  const host = fadedOut.body.appendChild(new FakeElement("div", fadedOut));
  const closing = host.appendChild(new FakeElement("div", fadedOut)) as Modal;
  closing.setAttribute("aria-modal", "true");
  closing.getClientRects = () => [{}];
  (fadedOut.window as unknown as { getComputedStyle: (element: unknown) => { display: string; visibility: string; opacity: string } }).getComputedStyle = (element) => ({
    display: "block",
    visibility: "visible",
    opacity: element === closing ? "0" : "1",
  });
  fadedOut.Tuti.open();
  expect(host.hasAttribute("inert")).toBe(true);
});

test("on a phone, a page's modal with no box of its own (display: contents) counts as showing when what's in it is", async () => {
  type Shown = FakeElement & { checkVisibility?: () => boolean };
  const page = loadWidget({ narrow: true });
  const app = page.body.appendChild(new FakeElement("div", page));
  const dialog = app.appendChild(new FakeElement("div", page)) as Shown;
  dialog.setAttribute("aria-modal", "true");
  // No box, so checkVisibility says no; what's in it shows.
  dialog.checkVisibility = () => false;
  const content = dialog.appendChild(new FakeElement("div", page)) as Shown;
  content.checkVisibility = () => true;
  (page.window as unknown as { getComputedStyle: (element: unknown) => { display: string; visibility: string } }).getComputedStyle = (element) => ({
    display: element === dialog ? "contents" : "block",
    visibility: "visible",
  });
  page.Tuti.open();
  expect(app.hasAttribute("inert")).toBe(false);
});

test("on a phone, a page's modal that closes by a class or style (no attribute the loader hears) has the page covered once it's gone", async () => {
  vi.useFakeTimers();
  try {
    const page = loadWidget({ narrow: true });
    const app = page.body.appendChild(new FakeElement("div", page));
    const dialog = app.appendChild(new FakeElement("div", page)) as FakeElement & { checkVisibility?: () => boolean };
    dialog.setAttribute("aria-modal", "true");
    let shown = true;
    dialog.checkVisibility = () => shown;
    page.Tuti.open();
    expect(app.hasAttribute("inert")).toBe(false);
    // Hidden by a style the page sets (Alpine's x-show, say): nothing the observer hears.
    shown = false;
    vi.advanceTimersByTime(300);
    expect(app.hasAttribute("inert")).toBe(true);
    page.Tuti.close();
    expect(app.hasAttribute("inert")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("on a phone, a modal of the page's opened inside what the panel covers (its own move of focus failed, inert) gets focus as the panel closes", async () => {
  const page = loadWidget({ narrow: true });
  const app = page.body.appendChild(new FakeElement("div", page));
  const dialog = app.appendChild(new FakeElement("div", page)) as FakeElement & { checkVisibility?: () => boolean };
  dialog.setAttribute("aria-modal", "false");
  page.Tuti.open();
  expect(app.hasAttribute("inert")).toBe(true);
  // The page opens it in place; focus stays where it was (in the panel).
  dialog.setAttribute("aria-modal", "true");
  page.mutated();
  expect(app.hasAttribute("inert")).toBe(false);
  expect(page.document.activeElement).toBe(dialog);
  expect(dialog.getAttribute("tabindex")).toBe("-1");
});

test("on a phone, a page's modal library that saves what's inert as it opens (Headless UI) and puts it back as it closes doesn't leave the page inert", async () => {
  vi.useFakeTimers();
  try {
    const page = loadWidget({ narrow: true });
    const app = page.body.appendChild(new FakeElement("div", page));
    page.Tuti.open();
    expect(app.hasAttribute("inert")).toBe(true);
    // The library opens its dialog: it records the page's inert (the loader's) and makes it inert itself.
    const saved = app.hasAttribute("inert");
    app.setAttribute("inert", "");
    const popup = page.body.appendChild(new FakeElement("div", page));
    popup.setAttribute("aria-modal", "true");
    page.mutated();
    // The panel closes for it.
    expect(page.panel.hasAttribute("inert")).toBe(true);
    // Closed: it puts back what it recorded.
    page.body.children.splice(page.body.children.indexOf(popup), 1);
    if (saved) app.setAttribute("inert", "");
    vi.advanceTimersByTime(300);
    expect(app.hasAttribute("inert")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("on a phone, help opened again from that library's modal, which then closes, has the page covered till the panel closes", async () => {
  vi.useFakeTimers();
  try {
    const page = loadWidget({ narrow: true });
    const app = page.body.appendChild(new FakeElement("div", page));
    page.Tuti.open();
    // The library's dialog opens (recording the loader's inert, setting its own): the panel closes.
    const saved = app.hasAttribute("inert");
    app.setAttribute("inert", "");
    const popup = page.body.appendChild(new FakeElement("div", page));
    popup.setAttribute("aria-modal", "true");
    page.mutated();
    // Help opened from inside it a moment later: waits, uncovered, while it shows.
    vi.advanceTimersByTime(100);
    page.Tuti.open();
    vi.advanceTimersByTime(200);
    // It closes, putting back what it recorded; the panel covers the page (and both checks run once more).
    page.body.children.splice(page.body.children.indexOf(popup), 1);
    if (saved) app.setAttribute("inert", "");
    page.mutated();
    vi.advanceTimersByTime(600);
    expect(app.hasAttribute("inert")).toBe(true);
    page.Tuti.close();
    expect(app.hasAttribute("inert")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("on a phone, help opened over a modal of the page's is a card, the modal in sight; the whole screen once it's gone", async () => {
  vi.useFakeTimers();
  try {
    const page = loadWidget({ narrow: true });
    const app = page.body.appendChild(new FakeElement("div", page));
    const dialog = app.appendChild(new FakeElement("div", page)) as FakeElement & { checkVisibility?: () => boolean };
    dialog.setAttribute("aria-modal", "true");
    let shown = true;
    dialog.checkVisibility = () => shown;
    page.Tuti.open();
    expect(page.panel.style.top).toBe("auto");
    expect(page.panel.style.borderRadius).toBe("14px");
    expect(page.panel.hasAttribute("data-covering")).toBe(false);
    // As it closes, the modal's library puts back the panel's inert as it found it (closed before).
    shown = false;
    page.panel.setAttribute("inert", "");
    vi.advanceTimersByTime(300);
    expect(app.hasAttribute("inert")).toBe(true);
    expect(page.panel.style.top).toBe("0");
    expect(page.panel.hasAttribute("data-covering")).toBe(true);
    expect(page.panel.hasAttribute("inert")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("on a phone, a modal of the page's fading in once the panel covers it (wherever it is) closes the panel once it shows, each watched for a fade's length", async () => {
  vi.useFakeTimers();
  try {
    type Modal = FakeElement & { checkVisibility?: (options?: { opacityProperty?: boolean }) => boolean };
    const fadingIn = (modal: Modal) => {
      let faded = true;
      modal.setAttribute("aria-modal", "true");
      modal.checkVisibility = (options) => !(faded && options?.opacityProperty);
      return () => (faded = false);
    };
    // Hidden whatever's counted (display: none): covered, and nothing checked again.
    const quiet = loadWidget({ narrow: true });
    quiet.Tuti.open();
    const timers = vi.getTimerCount();
    const closed = quiet.body.appendChild(new FakeElement("div", quiet)) as Modal;
    closed.setAttribute("aria-modal", "true");
    closed.checkVisibility = () => false;
    quiet.mutated();
    expect(closed.hasAttribute("inert")).toBe(true);
    expect(vi.getTimerCount()).toBe(timers);

    // Into a container that was there (and covered) before: the dialog's portal, say.
    const page = loadWidget({ narrow: true });
    const portal = page.body.appendChild(new FakeElement("div", page));
    page.Tuti.open();
    expect(portal.hasAttribute("inert")).toBe(true);
    const show = fadingIn(portal.appendChild(new FakeElement("div", page)) as Modal);
    page.mutated();
    vi.advanceTimersByTime(300);
    show();
    vi.advanceTimersByTime(300);
    expect(page.panel.hasAttribute("inert")).toBe(true);
    expect(portal.hasAttribute("inert")).toBe(false);

    // One kept closed at opacity 0 (a consent manager's) is let go after a fade's length; one fading in late gets its own.
    const later = loadWidget({ narrow: true });
    const app = later.body.appendChild(new FakeElement("div", later));
    later.Tuti.open();
    fadingIn(later.body.appendChild(new FakeElement("div", later)) as Modal);
    later.mutated();
    vi.advanceTimersByTime(1900);
    const appear = fadingIn(later.body.appendChild(new FakeElement("div", later)) as Modal);
    later.mutated();
    vi.advanceTimersByTime(400);
    appear();
    vi.advanceTimersByTime(300);
    expect(later.panel.hasAttribute("inert")).toBe(true);
    expect(app.hasAttribute("inert")).toBe(false);

    // One let go (kept at opacity 0 past a fade's length) gets a fresh wait when the panel opens again, and fades in then.
    const again = loadWidget({ narrow: true });
    again.Tuti.open();
    const reused = again.body.appendChild(new FakeElement("div", again)) as Modal;
    const reveal = fadingIn(reused);
    again.mutated();
    vi.advanceTimersByTime(2500);
    again.Tuti.close();
    again.Tuti.open();
    vi.advanceTimersByTime(300);
    reveal();
    vi.advanceTimersByTime(300);
    expect(again.panel.hasAttribute("inert")).toBe(true);
    expect(reused.hasAttribute("inert")).toBe(false);

  } finally {
    vi.useRealTimers();
  }
});

test("on a phone, a native dialog of the page's opened over everything once the panel covers it (showModal) closes the panel", async () => {
  const page = loadWidget({ narrow: true });
  const dialog = page.body.appendChild(new FakeElement("dialog", page));
  let modal = false;
  (page.document as unknown as { querySelector: (selector: string) => unknown }).querySelector = (selector) => (selector === "dialog:modal" && modal ? dialog : null);
  page.Tuti.open();
  expect(dialog.hasAttribute("inert")).toBe(true);
  // The page opens it with showModal() (it gets `open`, and matches dialog:modal).
  modal = true;
  dialog.setAttribute("open", "");
  page.mutated();
  // Closed: the panel is out of reach.
  expect(page.panel.hasAttribute("inert")).toBe(true);
  expect(dialog.hasAttribute("inert")).toBe(false);
});

/** The popup's buttons and text, by what they say. */
function popupParts(popup: FakeElement) {
  const all = (element: FakeElement): FakeElement[] => element.children.flatMap((child) => (child instanceof FakeElement ? [child, ...all(child)] : []));
  const parts = all(popup);
  const pills = parts.filter((part) => part.tagName === "button" && part.hasAttribute("aria-pressed"));
  return {
    /** Its reactions: each one's name for screen readers, whether it's theirs, and whether it can be pressed. */
    get reactions() {
      return pills.map((pill) => ({ label: pill.getAttribute("aria-label"), pressed: pill.getAttribute("aria-pressed") === "true", enabled: !pill.disabled }));
    },
    pill: (emoji: string) => pills.find((pill) => (pill.children[0] as FakeElement).textContent === emoji)!,
    texts: parts.map((part) => part.textContent).filter(Boolean),
    cover: parts.find((part) => part.tagName === "img"),
    readMore: parts.find((part) => part.tagName === "button" && part.textContent === "Read more")!,
    close: parts.find((part) => part.tagName === "button" && part.getAttribute("aria-label") === "Close")!,
  };
}

const ANNOUNCED = {
  latest: "2026-10-18T10:00:00.000Z",
  now: "2026-10-18T12:00:00.000Z",
  launcher: null,
  announcement: { slug: "dark-mode", title: "Dark mode", excerpt: "The app follows your system's theme now.", image: "https://app.tuti.example/api/media/m1/480.webp" },
};
/** This browser last loaded a page with the widget then. */
const visitedAt = (at: string) => (page: FakePage) => page.stored.set("tuti:visit:acme", at);

test("an announcement published since this browser's last visit pops up by the launcher: cover, title, excerpt, Read more and Close; it never takes focus", async () => {
  const page = loadWidget({ latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  const focused = page.document.activeElement;
  await settled();
  const popup = page.popup!;
  expect(popup.getAttribute("aria-label")).toBe("What's new");
  const parts = popupParts(popup);
  // Its reactions between the excerpt and Read more: bare emoji while nobody has reacted.
  expect(parts.texts).toEqual(["Dark mode", "The app follows your system's theme now.", "👍", "❤️", "🎉", "Read more"]);
  expect(parts.cover!.src).toBe("https://app.tuti.example/api/media/m1/480.webp");
  // On the launcher's side, above it; after the launcher, so Tab reaches it next.
  expect(popup.style).toMatchObject({ position: "fixed", bottom: "88px", right: "20px", left: "auto", maxHeight: "calc(100dvh - 108px)" });
  expect(page.body.children.indexOf(popup)).toBeGreaterThan(page.body.children.indexOf(page.button));
  expect(page.document.activeElement).toBe(focused);
  // Its edge, the panel's: a faint ring in the mode's ink (the fake page is light), and in dark.
  expect(popup.style.border).toBe("1px solid rgba(0, 0, 0, 0.08)");
  const dark = loadWidget({ latest: ANNOUNCED, attributes: { "data-theme": "dark" }, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(dark.popup!.style.border).toBe("1px solid rgba(255, 255, 255, 0.1)");
  // This page view is the last visit now: as when the answer was made (the server's clock; a browser may reuse an answer).
  expect(page.stored.get("tuti:visit:acme")).toBe("2026-10-18T12:00:00.000Z");
});

test("no popup on a first visit, for an announcement from before the last visit (the dot still shows), or with the popup off", async () => {
  const first = loadWidget({ latest: ANNOUNCED });
  await settled();
  expect(first.popup).toBeUndefined();
  expect(first.stored.get("tuti:visit:acme")).toBe("2026-10-18T12:00:00.000Z");

  const before = loadWidget({ latest: ANNOUNCED, before: visitedAt("2026-10-19T00:00:00.000Z") });
  await settled();
  expect(before.popup).toBeUndefined();
  expect(before.Tuti.unseen()).toBe(true);
  expect(before.button!.getAttribute("aria-label")).toBe("Feedback, new updates");

  const off = loadWidget({ latest: LATEST, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(off.popup).toBeUndefined();
});

test("no popup for an announcement seen already (here or, for someone signed in, elsewhere), or with What's new turned off", async () => {
  const here = loadWidget({ latest: ANNOUNCED, seenHere: "2026-10-18T10:00:00.000Z", before: visitedAt("2026-10-17T00:00:00.000Z") });
  const elsewhere = loadWidget({ settings: { identify: token }, latest: ANNOUNCED, seen: "2026-10-19T00:00:00.000Z", before: visitedAt("2026-10-17T00:00:00.000Z") });
  const hidden = loadWidget({ latest: { ...ANNOUNCED, hidden: ["whatsNew"] }, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect([here.popup, elsewhere.popup, hidden.popup]).toEqual([undefined, undefined, undefined]);
});

test("Close keeps the popup away for that entry in this browser, without marking it seen; focus goes to the launcher; a newer one can pop up", async () => {
  const page = loadWidget({ latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  popupParts(page.popup!).close.click();
  expect(page.popup).toBeUndefined();
  expect(page.stored.get("tuti:popup:acme")).toBe("dark-mode");
  expect(page.document.activeElement).toBe(page.button);
  // Focus the loader put there: the visitor isn't reaching for the launcher, so the panel's page doesn't load.
  expect(page.frame).toBeUndefined();
  expect(page.Tuti.unseen()).toBe(true);
  expect(page.stored.get("tuti:seen:acme")).toBeUndefined();

  const again = loadWidget({ latest: ANNOUNCED, before: (p) => (visitedAt("2026-10-17T00:00:00.000Z")(p), p.stored.set("tuti:popup:acme", "dark-mode")) });
  await settled();
  expect(again.popup).toBeUndefined();
  const newer = { ...ANNOUNCED, latest: "2026-10-20T10:00:00.000Z", announcement: { ...ANNOUNCED.announcement, slug: "exports", title: "Exports" } };
  const next = loadWidget({ latest: newer, before: (p) => (visitedAt("2026-10-19T00:00:00.000Z")(p), p.stored.set("tuti:popup:acme", "dark-mode")) });
  await settled();
  expect(popupParts(next.popup!).texts[0]).toBe("Exports");
});

test("Close hides the popup for this page view even when the browser refuses storage writes", async () => {
  const page = loadWidget({
    latest: ANNOUNCED,
    before: (p) => {
      visitedAt("2026-10-17T00:00:00.000Z")(p);
      (p.window.localStorage as { setItem: () => void }).setItem = () => {
        throw new DOMException("Blocked", "SecurityError");
      };
    },
  });
  await settled();
  popupParts(page.popup!).close.click();
  expect(page.popup).toBeUndefined();
});

test("taken away under the keyboard (signed in, so it's checked elsewhere first), the popup leaves focus on the launcher", async () => {
  const page = loadWidget({ latest: ANNOUNCED, seenAfter: new Promise(() => {}), before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  popupParts(page.popup!).close.focus();
  page.Tuti.identify(token);
  await settled();
  expect(page.popup).toBeUndefined();
  expect(page.document.activeElement).toBe(page.button);
  expect(page.frame).toBeUndefined();
});

test("shown once is enough: a reload that reuses the app's answer (cached a minute) doesn't bring it back", async () => {
  const page = loadWidget({ latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(page.popup).toBeDefined();
  expect(page.stored.get("tuti:popup:acme")).toBe("dark-mode");
  // The same answer again, and a last visit from before it, as a reload within the minute would have.
  const reloaded = loadWidget({ latest: ANNOUNCED, before: (p) => (visitedAt("2026-10-17T00:00:00.000Z")(p), p.stored.set("tuti:popup:acme", "dark-mode")) });
  await settled();
  expect(reloaded.popup).toBeUndefined();
});

test("without an answer from the app, no visit is recorded: the last one still counts next time", async () => {
  const page = loadWidget({ latest: null, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(page.stored.get("tuti:visit:acme")).toBe("2026-10-17T00:00:00.000Z");
});

test("Read more opens the panel at the entry and the popup is gone for good; it hides while the panel is open", async () => {
  const page = loadWidget({ latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  page.Tuti.open();
  expect(page.popup).toBeUndefined();
  page.Tuti.close();
  expect(page.popup).toBeDefined();
  popupParts(page.popup!).readMore.click();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=whats-new&entry=dark-mode");
  expect(page.panel.style.display).toBe("block");
  expect(page.stored.get("tuti:popup:acme")).toBe("dark-mode");
  // Read, it's seen: the dot goes.
  expect(page.Tuti.unseen()).toBe(false);
  expect(page.stored.get("tuti:seen:acme")).toBe("2026-10-18T10:00:00.000Z");
  page.Tuti.close();
  expect(page.popup).toBeUndefined();
});

test("Read more from someone the page signs in is recorded for them, so their other devices know", async () => {
  const page = loadWidget({ settings: { identify: token }, latest: ANNOUNCED, seen: null, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  popupParts(page.popup!).readMore.click();
  await settled();
  expect(page.seenRequests.at(-1)![1]).toMatchObject({ method: "POST", body: JSON.stringify({ at: "2026-10-18T10:00:00.000Z" }) });
});

const REACTED = { ...ANNOUNCED, announcement: { ...ANNOUNCED.announcement, reactions: { thumbs_up: 0, heart: 1234, tada: 2 } } };

test("the card's reactions show everyone's counts above zero; signed out, they can't be pressed and say to sign in", async () => {
  const page = loadWidget({ latest: REACTED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  const parts = popupParts(page.popup!);
  expect(parts.reactions).toEqual([
    { label: "React with 👍", pressed: false, enabled: false },
    { label: "React with ❤️ (1,234)", pressed: false, enabled: false },
    { label: "React with 🎉 (2)", pressed: false, enabled: false },
  ]);
  expect(parts.pill("🎉").title).toBe("Sign in to react");
  parts.pill("🎉").click();
  await settled();
  expect(page.seenRequests).toEqual([]);
});

test("someone the page signs in sees which are theirs, and a reaction shows at once and saves the state wanted; the card stays, unseen", async () => {
  const saves: object[] = [];
  let answer: (counts: object | null) => void = () => {};
  const page = loadWidget({
    settings: { identify: token },
    latest: REACTED,
    mine: () => ["tada"],
    react: (body) => (saves.push(body), new Promise((resolve) => (answer = resolve))),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  // Theirs are asked about with what they've seen, for the card's entry.
  expect(page.seenRequests[0]![0]).toBe("https://app.tuti.example/api/widget/seen?project=acme&entry=dark-mode");
  expect(popupParts(page.popup!).reactions).toEqual([
    { label: "React with 👍", pressed: false, enabled: true },
    { label: "React with ❤️ (1,234)", pressed: false, enabled: true },
    { label: "React with 🎉 (2)", pressed: true, enabled: true },
  ]);
  popupParts(page.popup!).pill("👍").click();
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍 (1)", pressed: true, enabled: true });
  await settled();
  expect(saves).toEqual([{ entry: "dark-mode", reaction: "thumbs_up", reacted: true }]);
  // The server's count once it's saved (someone else reacted meanwhile).
  answer({ reactions: { thumbs_up: 2, heart: 1234, tada: 2 } });
  await settled();
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍 (2)", pressed: true, enabled: true });
  // Taking one back says so (not a toggle).
  popupParts(page.popup!).pill("🎉").click();
  await settled();
  expect(saves.at(-1)).toEqual({ entry: "dark-mode", reaction: "tada", reacted: false });
  expect(page.popup).toBeDefined();
  expect(page.frame).toBeUndefined();
  expect(page.Tuti.unseen()).toBe(true);
  expect(page.stored.get("tuti:seen:acme")).toBeUndefined();
});

test("one save at a time per reaction: a click while it's under way (the pill busy) is dropped, so two can't land out of order", async () => {
  const saves: object[] = [];
  let answer: (counts: object | null) => void = () => {};
  const page = loadWidget({
    settings: { identify: token },
    latest: REACTED,
    mine: () => [],
    react: (body) => (saves.push(body), new Promise((resolve) => (answer = resolve))),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  popupParts(page.popup!).pill("❤️").click();
  popupParts(page.popup!).pill("❤️").click();
  await settled();
  expect(saves).toEqual([{ entry: "dark-mode", reaction: "heart", reacted: true }]);
  expect(popupParts(page.popup!).reactions[1]!.pressed).toBe(true);
  expect(popupParts(page.popup!).pill("❤️").getAttribute("aria-busy")).toBe("true");
  answer({ reactions: { thumbs_up: 0, heart: 1235, tada: 2 } });
  await settled();
  expect(popupParts(page.popup!).pill("❤️").getAttribute("aria-busy")).toBe("false");
  // Saved, it can be taken back.
  popupParts(page.popup!).pill("❤️").click();
  await settled();
  expect(saves.at(-1)).toEqual({ entry: "dark-mode", reaction: "heart", reacted: false });
});

test("a reaction that isn't saved goes back: refused, or answered without counts (a release from before reactions); one saved after the page switched people changes nobody's", async () => {
  let answer: (counts: object | null) => void = () => {};
  const page = loadWidget({
    settings: { identify: token },
    latest: REACTED,
    mine: (bearer) => (bearer === "sso-token" ? ["tada"] : []),
    react: () => new Promise((resolve) => (answer = resolve)),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  for (const reply of [null, { seen: "2026-10-18T12:00:00.000Z" }]) {
    popupParts(page.popup!).pill("❤️").click();
    await settled();
    answer(reply);
    await settled();
    expect(popupParts(page.popup!).reactions[1]).toEqual({ label: "React with ❤️ (1,234)", pressed: false, enabled: true });
  }

  // Taking 🎉 back, then the page switches people before the save fails: the count goes back (it's everyone's), but 🎉
  // isn't the new person's.
  popupParts(page.popup!).pill("🎉").click();
  await settled();
  expect(popupParts(page.popup!).reactions[2]).toEqual({ label: "React with 🎉 (1)", pressed: false, enabled: true });
  page.Tuti.identify(() => Promise.resolve("someone-else"));
  await settled();
  answer(null);
  await settled();
  expect(popupParts(page.popup!).reactions[2]).toEqual({ label: "React with 🎉 (2)", pressed: false, enabled: true });
});

test("a click's save goes as its person: the page switching people while their token's on its way sends nothing for anyone", async () => {
  const saves: object[] = [];
  let tokens = 0;
  let giveToken: (token: string) => void = () => {};
  const page = loadWidget({
    // The first person's tokens: at once for what they've seen, then one that takes a while (the click's).
    settings: { identify: () => (++tokens === 1 ? Promise.resolve("sso-token") : new Promise<string>((resolve) => (giveToken = resolve))) },
    latest: REACTED,
    mine: (bearer) => (bearer === "sso-token" ? ["tada"] : []),
    react: (body) => (saves.push(body), Promise.resolve({ reactions: { thumbs_up: 1, heart: 1234, tada: 2 } })),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  popupParts(page.popup!).pill("👍").click();
  await settled();
  page.Tuti.identify(() => Promise.resolve("someone-else"));
  await settled();
  giveToken("sso-token");
  await settled();
  expect(saves).toEqual([]);
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍", pressed: false, enabled: true });
});

test("a reaction that isn't saved puts back the count shown before the click, even one under a minute's cache of 0", async () => {
  let answer: (counts: object | null) => void = () => {};
  const page = loadWidget({
    settings: { identify: token },
    // Everyone's (cached) says no 👍 yet, though theirs is in.
    latest: REACTED,
    mine: () => ["thumbs_up"],
    react: () => new Promise((resolve) => (answer = resolve)),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  popupParts(page.popup!).pill("👍").click();
  await settled();
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍", pressed: false, enabled: true });
  answer(null);
  await settled();
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍", pressed: true, enabled: true });
});

test("a save the last person left waiting on their token holds nobody up: the next person's click on that pill saves", async () => {
  const saves: object[] = [];
  let tokens = 0;
  const page = loadWidget({
    // The first person's token for their click never comes.
    settings: { identify: () => (++tokens === 1 ? Promise.resolve("sso-token") : new Promise<string>(() => {})) },
    latest: REACTED,
    mine: () => [],
    react: (body) => (saves.push(body), Promise.resolve({ reactions: { thumbs_up: 1, heart: 1234, tada: 2 } })),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  popupParts(page.popup!).pill("👍").click();
  await settled();
  page.Tuti.identify(() => Promise.resolve("someone-else"));
  await settled();
  expect(popupParts(page.popup!).pill("👍").getAttribute("aria-busy")).toBe("false");
  popupParts(page.popup!).pill("👍").click();
  await settled();
  expect(saves).toEqual([{ entry: "dark-mode", reaction: "thumbs_up", reacted: true }]);
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍 (1)", pressed: true, enabled: true });
});

test("a save the page moved on from doesn't undo a count the server gave since: the last person's failing after the next one's saved", async () => {
  let tokens = 0;
  let giveToken: (token: string) => void = () => {};
  const page = loadWidget({
    settings: { identify: () => (++tokens === 1 ? Promise.resolve("sso-token") : new Promise<string>((resolve) => (giveToken = resolve))) },
    latest: REACTED,
    mine: () => [],
    react: () => Promise.resolve({ reactions: { thumbs_up: 1, heart: 1234, tada: 2 } }),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  popupParts(page.popup!).pill("👍").click();
  await settled();
  page.Tuti.identify(() => Promise.resolve("someone-else"));
  await settled();
  // The next person's 👍, saved: the server's count leaves out the last person's, never sent.
  popupParts(page.popup!).pill("👍").click();
  await settled();
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍 (1)", pressed: true, enabled: true });
  giveToken("sso-token");
  await settled();
  expect(popupParts(page.popup!).reactions[0]).toEqual({ label: "React with 👍 (1)", pressed: true, enabled: true });
});

test("on the portal's own pages the card has no reactions: its readers sign in there by its cookie, and react on the entry's page", async () => {
  const page = loadWidget({
    attributes: { "data-on-portal": "" },
    latest: REACTED,
    before: (p) => (visitedAt("2026-10-17T00:00:00.000Z")(p), (p.window.location = { pathname: "/roadmap", origin: "https://acme.com" })),
  });
  await settled();
  expect(page.popup).toBeDefined();
  expect(popupParts(page.popup!).reactions).toEqual([]);
});

test("a cover that doesn't load goes, and the title makes room for Close", async () => {
  const page = loadWidget({ latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  const { cover, texts } = popupParts(page.popup!);
  (cover!.onerror as () => void)();
  const title = popupParts(page.popup!);
  expect(title.cover).toBeUndefined();
  const all = (element: FakeElement): FakeElement[] => element.children.flatMap((child) => (child instanceof FakeElement ? [child, ...all(child)] : []));
  expect(all(page.popup!).find((part) => part.textContent === texts[0])!.style.paddingRight).toBe("28px");
});

test("signed in after the popup showed, it waits for what they've seen elsewhere, and doesn't come back if they've read it", async () => {
  let answer = () => {};
  const page = loadWidget({ latest: ANNOUNCED, seen: "2026-10-19T00:00:00.000Z", seenAfter: new Promise<void>((resolve) => (answer = resolve)), before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(page.popup).toBeDefined();
  page.Tuti.identify(token);
  expect(page.popup).toBeUndefined();
  answer();
  await settled();
  await settled();
  expect(page.popup).toBeUndefined();
  expect(page.Tuti.unseen()).toBe(false);
});

test("no popup on the portal's changelog pages, where the announcement is already", async () => {
  const location = { pathname: "/help/changelog/7", origin: "https://acme.com" };
  const page = loadWidget({ attributes: { "data-on-portal": "/help" }, latest: ANNOUNCED, before: (p) => (visitedAt("2026-10-17T00:00:00.000Z")(p), (p.window.location = location)) });
  await settled();
  expect(page.popup).toBeUndefined();
  const home = loadWidget({ attributes: { "data-on-portal": "/help" }, latest: ANNOUNCED, before: (p) => (visitedAt("2026-10-17T00:00:00.000Z")(p), (p.window.location = { ...location, pathname: "/help" })) });
  await settled();
  expect(home.popup).toBeDefined();
  expect(home.popup!.id).toBe("tuti-popup");
  // The portal goes to its changelog without reloading the script: the page changing takes it away.
  (home.window.location as { pathname: string }).pathname = "/help/changelog";
  home.mutated();
  expect(home.popup).toBeUndefined();
});

test("beside a portal article's Ask a question bar (the launcher stays there), the popup shows and the visit is recorded, as on any page", async () => {
  const page = loadWidget({
    attributes: { "data-on-portal": "" },
    latest: ANNOUNCED,
    before: (p) => {
      visitedAt("2026-10-17T00:00:00.000Z")(p);
      p.window.location = { pathname: "/help/sso", origin: "https://acme.com" };
      Object.assign(p.document, { querySelector: (selector: string) => (selector === "[data-ask-bar]" ? {} : null) });
    },
  });
  await settled();
  expect(page.popup).toBeDefined();
  expect(page.stored.get("tuti:visit:acme")).toBe(ANNOUNCED.now);
});

test("no popup inline or as a sidebar; with the launcher hidden, in its corner; on the left with a left launcher", async () => {
  for (const attributes of [{ "data-display": "inline" }, { "data-display": "sidebar" }] as Record<string, string>[]) {
    const page = loadWidget({ attributes, latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
    await settled();
    expect(page.popup).toBeUndefined();
  }
  // A page with its own button (data-hide-launcher, TutiSettings.hideLauncher) still hears of the news.
  for (const page of [
    loadWidget({ attributes: { "data-hide-launcher": "" }, latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") }),
    loadWidget({ settings: { hideLauncher: true }, latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") }),
  ]) {
    await settled();
    // As tall as the screen allows, less 20px above and below.
    expect(page.popup!.style).toMatchObject({ bottom: "20px", right: "20px", left: "auto", maxHeight: "calc(100dvh - 40px)" });
  }
  // No launcher to go back to: the keyboard goes back where it came into the card from (the page's own button), on Close,
  // and once Read more's panel closes.
  const own = loadWidget({ attributes: { "data-hide-launcher": "" }, latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  const help = own.body.appendChild(new FakeElement("button", own));
  help.focus();
  popupParts(own.popup!).close.focus();
  popupParts(own.popup!).close.click();
  expect(own.popup).toBeUndefined();
  expect(own.document.activeElement).toBe(help);
  // Without scrolling the page back to it.
  expect(help.focusOptions).toEqual({ preventScroll: true });
  // Focus that left the card for the page (a field) stays there when Close is clicked (Safari doesn't focus a clicked button).
  const elsewhere = loadWidget({ attributes: { "data-hide-launcher": "" }, latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  const [start, field] = [elsewhere.body.appendChild(new FakeElement("button", elsewhere)), elsewhere.body.appendChild(new FakeElement("input", elsewhere))];
  start.focus();
  popupParts(elsewhere.popup!).close.focus();
  field.focus();
  popupParts(elsewhere.popup!).close.click();
  expect(elsewhere.document.activeElement).toBe(field);
  const reader = loadWidget({ attributes: { "data-hide-launcher": "" }, latest: ANNOUNCED, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  const theirs = reader.body.appendChild(new FakeElement("button", reader));
  theirs.focus();
  popupParts(reader.popup!).readMore.focus();
  popupParts(reader.popup!).readMore.click();
  reader.Tuti.close();
  expect(reader.document.activeElement).toBe(theirs);
  // Taken away under the keyboard (signed in, so it's checked elsewhere first): back there too.
  const signed = loadWidget({ attributes: { "data-hide-launcher": "" }, latest: ANNOUNCED, seenAfter: new Promise(() => {}), before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  const button = signed.body.appendChild(new FakeElement("button", signed));
  button.focus();
  popupParts(signed.popup!).close.focus();
  signed.Tuti.identify(token);
  await settled();
  expect(signed.popup).toBeUndefined();
  expect(signed.document.activeElement).toBe(button);
  // Not on a portal whose team turned its launcher off (Show on your portal): the widget's there only for Ask AI.
  const portal = loadWidget({
    attributes: { "data-on-portal": "", "data-hide-launcher": "" },
    latest: ANNOUNCED,
    before: (p) => (visitedAt("2026-10-17T00:00:00.000Z")(p), (p.window.location = { pathname: "/roadmap", origin: "https://acme.com" })),
  });
  await settled();
  expect(portal.popup).toBeUndefined();
  const left = loadWidget({
    latest: { ...ANNOUNCED, launcher: { label: "Help", color: null, textColor: null, position: "bottom-left", icon: "chat", iconUrl: null } },
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  expect(left.popup!.style).toMatchObject({ left: "20px", right: "auto" });
});

test("a page view told an older answer (reused by the browser) records the visit as of that answer, so an announcement published since still pops up next time", async () => {
  // Told of "Faster search" only, by an answer made before "Dark mode" was published.
  const stale = loadWidget({ latest: { latest: "2026-10-16T10:00:00.000Z", launcher: null, now: "2026-10-18T09:00:00.000Z" }, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(stale.popup).toBeUndefined();
  const visit = stale.stored.get("tuti:visit:acme")!;
  expect(visit).toBe("2026-10-18T09:00:00.000Z");
  const next = loadWidget({ latest: ANNOUNCED, before: visitedAt(visit) });
  await settled();
  expect(next.popup).toBeDefined();
});

test("a public portal with a newer announcement for some reader groups: someone signed in who may read it gets the dot, nobody else, and the popup doesn't show everyone's older one as new", async () => {
  const GROUPS = { ...ANNOUNCED, groups: true };
  const newer = "2026-10-20T10:00:00.000Z";
  // Seen everyone's here already; the person's own latest is the newer group entry.
  const member = loadWidget({ settings: { identify: token }, latest: GROUPS, privateLatest: newer, seenHere: ANNOUNCED.latest, before: visitedAt("2026-10-17T00:00:00.000Z") });
  const outside = loadWidget({ settings: { identify: token }, latest: GROUPS, privateLatest: ANNOUNCED.latest, seenHere: ANNOUNCED.latest });
  const anonymous = loadWidget({ latest: GROUPS, seenHere: ANNOUNCED.latest });
  await settled();
  expect(member.Tuti.unseen()).toBe(true);
  expect(member.popup).toBeUndefined();
  expect(outside.Tuti.unseen()).toBe(false);
  expect(anonymous.Tuti.unseen()).toBe(false);
  expect(anonymous.seenRequests).toEqual([]);
  // Without the flag, a signed-in visitor who's seen everyone's isn't asked about it.
  const plain = loadWidget({ settings: { identify: token }, latest: ANNOUNCED, privateLatest: newer, seenHere: ANNOUNCED.latest });
  await settled();
  expect(plain.Tuti.unseen()).toBe(false);
});

test("a newer announcement for some groups lit for one person stops showing for the next, or once they're signed out; signed in after load, it's checked", async () => {
  const GROUPS = { ...LATEST, groups: true };
  const newer = "2026-10-20T10:00:00.000Z";
  const page = loadWidget({ settings: { identify: (() => Promise.resolve("ada")) as never }, latest: GROUPS, privateLatest: (who) => Promise.resolve(who === "ada" ? newer : LATEST.latest), seenHere: LATEST.latest });
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  page.Tuti.identify(() => Promise.resolve("bob"));
  await settled();
  expect(page.Tuti.unseen()).toBe(false);
  page.Tuti.identify(() => Promise.resolve("ada"));
  await settled();
  expect(page.Tuti.unseen()).toBe(true);
  page.Tuti.identify(() => Promise.resolve(""));
  await settled();
  expect(page.Tuti.unseen()).toBe(false);

  // Signed in only after the page loaded.
  const later = loadWidget({ latest: GROUPS, privateLatest: newer, seenHere: LATEST.latest });
  await settled();
  expect(later.Tuti.unseen()).toBe(false);
  later.Tuti.identify(token);
  await settled();
  expect(later.Tuti.unseen()).toBe(true);
});

test("with no announcement for everyone, a member's own newer one for their groups lights their dot", async () => {
  const member = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, groups: true }, privateLatest: "2026-10-20T10:00:00.000Z" });
  const outside = loadWidget({ settings: { identify: token }, latest: { latest: null, launcher: null, groups: true }, privateLatest: null });
  await settled();
  expect(member.Tuti.unseen()).toBe(true);
  expect(outside.Tuti.unseen()).toBe(false);
});

/** A newer announcement for the enterprise group, and its card as /api/widget/seen gives it to someone in it. */
const NEWER = "2026-10-20T10:00:00.000Z";
const GROUP_CARD = { slug: "sso", title: "Single sign-on", excerpt: "For your team.", image: null, reactions: { thumbs_up: 3, heart: 0, tada: 0 } };

test("someone signed in gets the popup for the newest announcement they may read: one for their groups, or a private portal's; their reactions go on it", async () => {
  const saves: object[] = [];
  const member = loadWidget({
    settings: { identify: token },
    latest: { ...ANNOUNCED, groups: true },
    privateLatest: NEWER,
    card: () => GROUP_CARD,
    mine: () => ["thumbs_up"],
    react: async (body) => (saves.push(body), { reactions: { thumbs_up: 2, heart: 0, tada: 0 } }),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  const privatePortal = loadWidget({
    attributes: { "data-locale": "de" },
    settings: { identify: token },
    latest: { latest: null, now: ANNOUNCED.now, launcher: null, private: true },
    privateLatest: NEWER,
    card: () => GROUP_CARD,
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  expect(popupParts(member.popup!).texts.slice(0, 2)).toEqual(["Single sign-on", "For your team."]);
  expect(popupParts(member.popup!).reactions[0]).toEqual({ label: "React with 👍 (3)", pressed: true, enabled: true });
  // Asked naming everyone's card (theirs, the answer brought, is the one their reactions are on).
  expect(member.seenRequests[0]![0]).toBe("https://app.tuti.example/api/widget/seen?project=acme&entry=dark-mode");
  popupParts(member.popup!).pill("👍").click();
  await settled();
  expect(saves).toEqual([{ entry: "sso", reaction: "thumbs_up", reacted: false }]);
  expect(popupParts(privatePortal.popup!).texts[0]).toBe("Single sign-on");
  // Their card asked in the widget's language, as everyone's is.
  expect(privatePortal.seenRequests[0]![0]).toBe("https://app.tuti.example/api/widget/seen?project=acme&language=de");

  // The popup's rules hold for it: never on a first visit, nor once it's seen elsewhere; closed, it stays away in this browser.
  const first = loadWidget({ settings: { identify: token }, latest: { ...ANNOUNCED, groups: true }, privateLatest: NEWER, card: () => GROUP_CARD });
  const seenElsewhere = loadWidget({ settings: { identify: token }, latest: { ...ANNOUNCED, groups: true }, privateLatest: NEWER, card: () => GROUP_CARD, seen: NEWER, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect([first.popup, seenElsewhere.popup]).toEqual([undefined, undefined]);
  expect(first.Tuti.unseen()).toBe(true);
  popupParts(member.popup!).close.click();
  expect(member.popup).toBeUndefined();
  expect(member.stored.get("tuti:popup:acme")).toBe("sso");
});

test("Tuti.identify again while the first lookup's out: the new person's answer is read, so their card's reactions can be pressed", async () => {
  let answer = () => {};
  const page = loadWidget({
    settings: { identify: token },
    latest: REACTED,
    mine: (bearer) => (bearer === "second-token" ? ["heart"] : ["tada"]),
    seenAfter: new Promise<void>((resolve) => (answer = resolve)),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  page.Tuti.identify(() => Promise.resolve("second-token"));
  await settled();
  answer();
  await settled();
  await settled();
  expect(popupParts(page.popup!).reactions).toEqual([
    { label: "React with 👍", pressed: false, enabled: true },
    { label: "React with ❤️ (1,234)", pressed: true, enabled: true },
    { label: "React with 🎉 (2)", pressed: false, enabled: true },
  ]);
});

test("Tuti.identify with someone else drops the last person's card at once; theirs, or everyone's, shows once their answer's in", async () => {
  let answer = () => {};
  const bobAnswers = new Promise<void>((resolve) => (answer = resolve));
  const page = loadWidget({
    settings: { identify: (() => Promise.resolve("ada")) as never },
    latest: { ...ANNOUNCED, groups: true },
    privateLatest: async (who) => (who === "ada" ? NEWER : (await bobAnswers, ANNOUNCED.latest)),
    card: (who) => (who === "ada" ? GROUP_CARD : ANNOUNCED.announcement),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  expect(popupParts(page.popup!).texts[0]).toBe("Single sign-on");
  page.Tuti.identify(() => Promise.resolve("bob"));
  expect(page.popup).toBeUndefined();
  await settled();
  expect(page.popup).toBeUndefined();
  answer();
  await settled();
  await settled();
  // Bob's newest is everyone's: its card.
  expect(popupParts(page.popup!).texts[0]).toBe("Dark mode");
});

test("a reaction whose save fails after the page switched people is undone on its own card, which shows its count rightly when it's back", async () => {
  let hold: (token: string) => void = () => {};
  let holding = false;
  const bob = () => (holding ? new Promise<string>((resolve) => (hold = resolve)) : Promise.resolve("bob"));
  const page = loadWidget({
    settings: { identify: bob },
    latest: { ...ANNOUNCED, groups: true, announcement: { ...ANNOUNCED.announcement, reactions: { thumbs_up: 0, heart: 0, tada: 0 } } },
    privateLatest: async (who) => (who === "ada" ? NEWER : ANNOUNCED.latest),
    card: (who) => (who === "ada" ? GROUP_CARD : undefined),
    react: async () => ({ reactions: { thumbs_up: 1, heart: 0, tada: 0 } }),
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  holding = true;
  popupParts(page.popup!).pill("👍").click();
  expect(popupParts(page.popup!).reactions[0]!.label).toBe("React with 👍 (1)");
  page.Tuti.identify(() => Promise.resolve("ada"));
  await settled();
  expect(popupParts(page.popup!).texts[0]).toBe("Single sign-on");
  // Bob's token comes after the switch: nothing's sent, and everyone's card loses the 👍 it showed.
  hold("bob");
  await settled();
  holding = false;
  page.Tuti.identify(bob);
  await settled();
  await settled();
  expect(popupParts(page.popup!).texts[0]).toBe("Dark mode");
  expect(popupParts(page.popup!).reactions[0]!.label).toBe("React with 👍");
});

/** The portal serves English (its default), German and Brazilian Portuguese. */
const LANGUAGES = { latest: null, launcher: null, languages: ["en", "de", "pt-BR"] };
/** The address of /api/widget/latest the script asked. */
const latestAsked = (page: FakePage) =>
  (page.window.fetch as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url)).find((url) => url.includes("/api/widget/latest"));

test("data-locale or TutiSettings.locale (the attribute first), else the browser's languages: the panel at that language's address, once the portal says it serves it", async () => {
  const at = async (options: Parameters<typeof loadWidget>[0]) => {
    const page = loadWidget({ latest: LANGUAGES, ...options });
    await settled();
    page.Tuti.open({ tab: "docs" });
    return page.frame!.src;
  };
  expect(await at({ attributes: { "data-locale": "de" } })).toBe("https://acme.tuti.example/de/widget?tab=docs");
  // A region's code is its language's; a code matched whatever its case.
  expect(await at({ attributes: { "data-locale": "de-AT" } })).toBe("https://acme.tuti.example/de/widget?tab=docs");
  expect(await at({ settings: { locale: "pt-br" } })).toBe("https://acme.tuti.example/pt-br/widget?tab=docs");
  expect(await at({ attributes: { "data-locale": "pt" } })).toBe("https://acme.tuti.example/pt-br/widget?tab=docs");
  expect(await at({ attributes: { "data-locale": "de" }, settings: { locale: "pt-BR" } })).toBe("https://acme.tuti.example/de/widget?tab=docs");
  // The site's locale wins over the browser's languages; without one, the first of those the portal serves.
  expect(await at({ attributes: { "data-locale": "en" }, browserLanguages: ["de-DE"] })).toBe("https://acme.tuti.example/widget?tab=docs");
  expect(await at({ browserLanguages: ["sv-SE", "de-CH", "en"] })).toBe("https://acme.tuti.example/de/widget?tab=docs");
  // The default language, one the portal doesn't serve, or no answer from the server: the default language's address.
  expect(await at({ attributes: { "data-locale": "fr" } })).toBe("https://acme.tuti.example/widget?tab=docs");
  expect(await at({ browserLanguages: ["en-US", "de"] })).toBe("https://acme.tuti.example/widget?tab=docs");
  expect(await at({ attributes: { "data-locale": "de" }, latest: null })).toBe("https://acme.tuti.example/widget?tab=docs");
  // Not a language tag: reported, and it's as if there were none.
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await at({ attributes: { "data-locale": "de/../x" }, browserLanguages: ["de"] })).toBe("https://acme.tuti.example/de/widget?tab=docs");
  expect(await at({ settings: { locale: 7 } })).toBe("https://acme.tuti.example/widget?tab=docs");
  expect(error).toHaveBeenCalledWith('Tuti widget: locale is a language tag, e.g. "de" or "pt-BR"');
  error.mockRestore();
  // The popup's card is asked for in it: the site's locale, else the browser's languages, for the server to match.
  const site = loadWidget({ attributes: { "data-locale": "de-AT" }, browserLanguages: ["fr"] });
  expect(latestAsked(site)).toBe("https://app.tuti.example/api/widget/latest?project=acme&language=de-AT");
  const browser = loadWidget({ browserLanguages: ["fr-CA", "de"] });
  expect(latestAsked(browser)).toBe(`https://app.tuti.example/api/widget/latest?project=acme&language=${encodeURIComponent("fr-CA,de")}`);
});

test("panels opened before the portal's languages are known move to the widget's language once they are: the floating one, inline ones, and articles opened in it", async () => {
  // Till the server answers: the default language's address.
  const slow = loadWidget({ attributes: { "data-locale": "de" }, latest: "hang", before: (page) => inlineMount(page, "docs") });
  slow.Tuti.open({ article: "a_7k2m9x4p" });
  expect(slow.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs&article=a_7k2m9x4p");
  expect(slow.inlineFrames.map((frame) => frame.src)).toEqual(["https://acme.tuti.example/widget?tab=docs&display=inline"]);
  // Its languages read: both to the article and tab they were given, at German's address.
  const later = loadWidget({ attributes: { "data-locale": "de" }, latest: LANGUAGES, before: (page) => inlineMount(page, "docs") });
  later.Tuti.open({ article: "a_7k2m9x4p" });
  expect(later.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs&article=a_7k2m9x4p");
  await settled();
  expect(later.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=docs&article=a_7k2m9x4p");
  expect(later.inlineFrames.map((frame) => frame.src)).toEqual(["https://acme.tuti.example/de/widget?tab=docs&display=inline"]);
  // A panel that has loaded meanwhile stays where it is (an idea half typed, an answer coming); its next page is in German.
  let answer = () => {};
  const loaded = loadWidget({ attributes: { "data-locale": "de" }, latest: LANGUAGES, latestAfter: new Promise<void>((resolve) => (answer = resolve)), before: (page) => inlineMount(page) });
  loaded.Tuti.open({ tab: "feedback" });
  for (const frame of [loaded.frame!, ...loaded.inlineFrames]) frame.listeners.load?.forEach((listener) => listener({}));
  answer();
  await settled();
  await settled();
  expect(loaded.frame!.src).toBe("https://acme.tuti.example/widget?tab=feedback");
  expect(loaded.inlineFrames.map((frame) => frame.src)).toEqual(["https://acme.tuti.example/widget?display=inline"]);
  // Opened again, or asked a question, it's as it was.
  loaded.Tuti.close();
  loaded.Tuti.open();
  loaded.Tuti.open({ ask: "Wie zahle ich?" });
  expect(loaded.frame!.src).toBe("https://acme.tuti.example/widget?tab=feedback");
  loaded.Tuti.open({ tab: "docs" });
  expect(loaded.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=docs");
  // Opened again, or by an article's element, it stays in German.
  later.Tuti.close();
  later.Tuti.open();
  expect(later.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=docs&article=a_7k2m9x4p");
  const help = later.body.appendChild(new FakeElement("button", later));
  help.setAttribute("data-tuti-article", "billing");
  help.click();
  expect(later.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=docs&article=billing");
});

test("the script's own words are in the widget's language: the popup's, the launcher's new updates and its Close on a phone", async () => {
  const page = loadWidget({ attributes: { "data-locale": "de" }, latest: { ...ANNOUNCED, languages: ["en", "de"] }, narrow: true, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(page.popup!.getAttribute("aria-label")).toBe("Neuigkeiten");
  const parts = popupParts(page.popup!);
  expect(parts.texts).toEqual(["Dark mode", "The app follows your system's theme now.", "👍", "❤️", "🎉", "Weiterlesen"]);
  const all = (element: FakeElement): FakeElement[] => element.children.flatMap((child) => (child instanceof FakeElement ? [child, ...all(child)] : []));
  const buttons = all(page.popup!).filter((part) => part.tagName === "button");
  expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Mit 👍 reagieren", "Mit ❤️ reagieren", "Mit 🎉 reagieren", "Weiterlesen", "Schließen"]);
  expect(page.button!.getAttribute("aria-label")).toBe("Feedback, Neuigkeiten");
  // Marked as German for screen readers on a site in another language; the card's text in its own (here the default's).
  expect(page.popup!.lang).toBe("de");
  const card = all(page.popup!).filter((part) => part.tagName === "div" && part.textContent);
  expect(card.map((part) => part.lang)).toEqual([undefined, undefined]);
  expect(page.panel.children.some((child) => child instanceof FakeElement && child.getAttribute("aria-label") === "Schließen")).toBe(true);
  expect((page.panel.children as FakeElement[]).find((child) => child instanceof FakeElement && child.getAttribute("aria-label") === "Schließen")!.lang).toBe("de");
  // The card's title and excerpt carry the language the server says they're in.
  const translated = loadWidget({
    attributes: { "data-locale": "de" },
    latest: { ...ANNOUNCED, languages: ["en", "de"], announcement: { ...ANNOUNCED.announcement, lang: "en" } },
    before: visitedAt("2026-10-17T00:00:00.000Z"),
  });
  await settled();
  expect(all(translated.popup!).filter((part) => part.tagName === "div" && part.textContent).map((part) => part.lang)).toEqual(["en", "en"]);
  // A language the portal doesn't serve: its default's words (here English), as the panel.
  const other = loadWidget({ attributes: { "data-locale": "fr" }, latest: { ...ANNOUNCED, languages: ["en", "de"] }, before: visitedAt("2026-10-17T00:00:00.000Z") });
  await settled();
  expect(popupParts(other.popup!).texts.at(-1)).toBe("Read more");
});

test("the portal's own tag: the panel in the page's language, at its address under the portal's path, also after the page moves to another", async () => {
  const location = { origin: "https://acme.example", pathname: "/help/de/help/billing" };
  const page = loadWidget({ attributes: { "data-on-portal": "/help" }, latest: LANGUAGES, before: (page) => Object.assign(page.window, { location }) });
  expect(latestAsked(page)).toBe("https://app.tuti.example/api/widget/latest?project=acme&from=portal&language=de");
  await settled();
  // The portal's Ask AI: the assistant in the page's language.
  page.Tuti.open({ ask: "Wie zahle ich?" });
  expect(page.frame!.src).toBe("https://acme.example/help/de/widget");
  page.Tuti.close();
  // At the default language's address (the switcher's way), opened again: the panel there.
  location.pathname = "/help/help/billing";
  page.Tuti.open();
  expect(page.frame!.src).toBe("https://acme.example/help/widget");
});

test("on the portal at its default language's address, the script's words are in that language", async () => {
  const location = { origin: "https://acme.example", pathname: "/help/help" };
  const page = loadWidget({
    attributes: { "data-on-portal": "/help" },
    latest: { ...ANNOUNCED, languages: ["de", "en"] },
    before: (page) => {
      Object.assign(page.window, { location });
      visitedAt("2026-10-17T00:00:00.000Z")(page);
    },
  });
  await settled();
  expect(page.popup!.getAttribute("aria-label")).toBe("Neuigkeiten");
  expect(popupParts(page.popup!).texts.at(-1)).toBe("Weiterlesen");
});

test("the launcher's own name is put in its new updates' words as it is, a $ too", async () => {
  const page = loadWidget({ latest: { latest: "2026-10-18T10:00:00.000Z", launcher: { label: "Save $$ & $&" } } });
  await settled();
  expect(page.button!.getAttribute("aria-label")).toBe("Save $$ & $&, new updates");
});

/** An SSO token whose claims are `claims` (unsigned: the script only reads it). */
const tokenWith = (claims: object) => `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;

test("the identify token's locale, where the site sets none: the panel moves to its language before it's handed the token, and the next page view starts there", async () => {
  const signedIn = tokenWith({ sub: "u1", locale: "de-DE" });
  const page = loadWidget({ settings: { identify: () => signedIn }, latest: LANGUAGES, browserLanguages: ["en"], before: (page) => void inlineMount(page) });
  await settled();
  page.Tuti.open();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  const frameWindow = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const inline = page.inlineFrames[0]!;
  const inlineWindow = inline.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  for (const ready of [frameWindow, inlineWindow]) page.message(ready, { type: "tuti:ready" });
  await settled();
  // Both to German's address; the token waits for the page there, which asks again.
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  expect(inline.src).toBe("https://acme.tuti.example/de/widget?display=inline");
  expect(handedTo(frameWindow)).toEqual([]);
  page.message(frameWindow, { type: "tuti:ready" });
  await settled();
  expect(frameWindow.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: signedIn }, "https://acme.tuti.example");
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  expect(page.stored.get("tuti:locale:acme")).toBe("de-DE");
  // The script's own words follow: the phone's Close.
  expect(page.panel.children.some((child) => child instanceof FakeElement && child.getAttribute("aria-label") === "Schließen")).toBe(true);

  // A panel in use (handed a token already) stays where it is when someone else signs in on the site; its next page is in
  // their language.
  const inUse = loadWidget({ settings: { identify: () => tokenWith({ sub: "u1" }) }, latest: LANGUAGES, browserLanguages: ["en"] });
  await settled();
  inUse.Tuti.open({ tab: "feedback" });
  loaded(inUse);
  inUse.message(inUse.frame!.contentWindow, { type: "tuti:ready" });
  await settled();
  const brazilian = tokenWith({ sub: "u2", locale: "pt-BR" });
  inUse.Tuti.identify(() => brazilian);
  await settled();
  expect(inUse.frame!.src).toBe("https://acme.tuti.example/widget?tab=feedback");
  expect(inUse.frame!.contentWindow).toMatchObject({ postMessage: expect.any(Function) });
  expect((inUse.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> }).postMessage).toHaveBeenLastCalledWith({ type: "tuti:identify", token: brazilian }, "https://acme.tuti.example");
  inUse.Tuti.open({ tab: "docs" });
  expect(inUse.frame!.src).toBe("https://acme.tuti.example/pt-br/widget?tab=docs");

  // The next page view that signs people in: German from the start (the browser says English).
  const next = loadWidget({ settings: { identify: () => signedIn }, latest: LANGUAGES, browserLanguages: ["en"], before: (later) => later.stored.set("tuti:locale:acme", "de-DE") });
  await settled();
  next.Tuti.open();
  expect(next.frame!.src).toBe("https://acme.tuti.example/de/widget");

  // Someone whose token says no language, or nobody: forgotten, and the browser's languages again.
  for (const given of [tokenWith({ sub: "u2" }), null, "not-a-token"]) {
    const other = loadWidget({ settings: { identify: () => given }, latest: LANGUAGES, before: (later) => later.stored.set("tuti:locale:acme", "de") });
    await settled();
    other.Tuti.open();
    expect(other.frame!.src).toBe("https://acme.tuti.example/de/widget");
    other.message(other.frame!.contentWindow, { type: "tuti:ready" });
    await settled();
    expect(other.stored.has("tuti:locale:acme")).toBe(false);
    expect(other.frame!.src).toBe("https://acme.tuti.example/widget");
  }
});

test("whether a panel was handed a token doesn't decide whether it moves: one still loading moves when the next token's language differs, and its new page gets that token", async () => {
  const second = tokenWith({ sub: "u2", locale: "de" });
  const page = loadWidget({ settings: { identify: () => tokenWith({ sub: "u1" }) }, latest: LANGUAGES, browserLanguages: ["en"], before: (page) => void inlineMount(page) });
  await settled();
  page.Tuti.open({ tab: "feedback" });
  for (const ready of [page.frame!, ...page.inlineFrames]) page.message(ready.contentWindow, { type: "tuti:ready" });
  await settled();
  page.Tuti.identify(() => second);
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=feedback");
  expect(page.inlineFrames.map((frame) => frame.src)).toEqual(["https://acme.tuti.example/de/widget?display=inline"]);
  const floating = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(floating, { type: "tuti:ready" });
  await settled();
  expect(floating.postMessage).toHaveBeenLastCalledWith({ type: "tuti:identify", token: second }, "https://acme.tuti.example");
});

test("a page that signs nobody in (no identify) doesn't take the last person's language; one that signs them in after it loads does", async () => {
  const page = loadWidget({ latest: LANGUAGES, browserLanguages: ["en"], before: (page) => page.stored.set("tuti:locale:acme", "de") });
  await settled();
  page.Tuti.open();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  page.message(page.frame!.contentWindow, { type: "tuti:ready" });
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  // Kept for the pages that sign people in: one that calls Tuti.identify late (after its own sign-in check) has it then.
  expect(page.stored.get("tuti:locale:acme")).toBe("de");
  const late = loadWidget({ latest: LANGUAGES, browserLanguages: ["en"], narrow: true, before: (page) => page.stored.set("tuti:locale:acme", "de") });
  await settled();
  late.Tuti.identify(() => tokenWith({ sub: "u1", locale: "de" }));
  expect(late.panel.children.some((child) => child instanceof FakeElement && child.getAttribute("aria-label") === "Schließen")).toBe(true);
  late.Tuti.open();
  expect(late.frame!.src).toBe("https://acme.tuti.example/de/widget");
});

test("the site's locale wins over the identify token's", async () => {
  const page = loadWidget({ attributes: { "data-locale": "pt-BR" }, settings: { identify: () => tokenWith({ sub: "u1", locale: "de" }) }, latest: LANGUAGES });
  await settled();
  page.Tuti.open();
  page.message(page.frame!.contentWindow, { type: "tuti:ready" });
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/pt-br/widget");
  expect(page.frame!.contentWindow).toMatchObject({ postMessage: expect.any(Function) });
  expect((page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> }).postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "tuti:identify", token: expect.any(String) }),
    "https://acme.tuti.example",
  );
  expect(page.stored.has("tuti:locale:acme")).toBe(false);
});

test("a panel whose page has loaded gets the token where it is when the token's language differs (its Docs may ask only once in use); its next page is in it", async () => {
  const german = tokenWith({ sub: "u1", locale: "de" });
  const page = loadWidget({ settings: { identify: () => german }, latest: LANGUAGES, browserLanguages: ["en"], before: (page) => void inlineMount(page) });
  await settled();
  page.Tuti.open({ tab: "docs" });
  const inline = page.inlineFrames[0]!;
  for (const frame of [page.frame!, inline]) frame.listeners.load?.forEach((listener) => listener({}));
  for (const frame of [page.frame!, inline]) page.message(frame.contentWindow, { type: "tuti:ready" });
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget?tab=docs");
  expect(inline.src).toBe("https://acme.tuti.example/widget?display=inline");
  for (const frame of [page.frame!, inline]) {
    expect((frame.contentWindow as { postMessage: ReturnType<typeof vi.fn> }).postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: german }, "https://acme.tuti.example");
  }
  page.Tuti.open({ tab: "feedback" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=feedback");
});

test("a token answered after another panel's moved this one to the token's language isn't handed to the page on its way out; the new page asks for its own", async () => {
  const german = tokenWith({ sub: "u1", locale: "de" });
  const answers: ((token: string) => void)[] = [];
  const page = loadWidget({
    settings: { identify: () => new Promise<string>((resolve) => answers.push(resolve)) },
    latest: LANGUAGES,
    browserLanguages: ["en"],
    before: (page) => void inlineMount(page),
  });
  await settled();
  page.Tuti.open();
  const floating = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(floating, { type: "tuti:ready" });
  page.message(page.inlineFrames[0]!.contentWindow, { type: "tuti:ready" });
  await settled();
  // The inline panel's token comes first: both panels to German's address.
  answers[1]!(german);
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  answers[0]!(german);
  await settled();
  expect(handedTo(floating)).toEqual([]);
  page.message(floating, { type: "tuti:ready" });
  await settled();
  answers.at(-1)!(german);
  await settled();
  expect(floating.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: german }, "https://acme.tuti.example");
});

test("a popup showing when the token's language arrives is reworded in it", async () => {
  const page = loadWidget({
    settings: { identify: () => tokenWith({ sub: "u1", locale: "de" }) },
    latest: { ...ANNOUNCED, languages: ["en", "de"] },
    browserLanguages: ["en"],
    before: (page) => {
      visitedAt("2026-10-17T00:00:00.000Z")(page);
      inlineMount(page);
    },
  });
  await settled();
  expect(popupParts(page.popup!).texts.at(-1)).toBe("Read more");
  page.message(page.inlineFrames[0]!.contentWindow, { type: "tuti:ready" });
  await settled();
  const popup = page.popup!;
  expect(popup.getAttribute("aria-label")).toBe("Neuigkeiten");
  const all = (element: FakeElement): FakeElement[] => element.children.flatMap((child) => (child instanceof FakeElement ? [child, ...all(child)] : []));
  expect(all(popup).filter((part) => part.tagName === "button").map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Mit 👍 reagieren", "Mit ❤️ reagieren", "Mit 🎉 reagieren", "Weiterlesen", "Schließen"]);
});

test("identify failing for a panel that another panel's token has moved meanwhile tells the page on its way out nothing; the new page asks for its own", async () => {
  const german = tokenWith({ sub: "u1", locale: "de" });
  const answers: { resolve: (token: string) => void; reject: (error: Error) => void }[] = [];
  const page = loadWidget({
    settings: { identify: () => new Promise<string>((resolve, reject) => answers.push({ resolve, reject })) },
    latest: LANGUAGES,
    browserLanguages: ["en"],
    before: (page) => void inlineMount(page),
  });
  await settled();
  page.Tuti.open();
  const floating = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(floating, { type: "tuti:ready" });
  page.message(page.inlineFrames[0]!.contentWindow, { type: "tuti:ready" });
  await settled();
  answers[1]!.resolve(german);
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  answers[0]!.reject(new Error("offline"));
  await settled();
  error.mockRestore();
  expect(handedTo(floating)).toEqual([]);
  page.message(floating, { type: "tuti:ready" });
  await settled();
  answers.at(-1)!.resolve(german);
  await settled();
  expect(floating.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: german }, "https://acme.tuti.example");
});

test("on the portal, a question for a panel whose page has since moved to another language goes to the panel's page in it, once that listens", async () => {
  const location = { origin: "https://acme.example", pathname: "/de/help" };
  const page = loadWidget({ attributes: { "data-on-portal": "" }, latest: LANGUAGES, before: (page) => Object.assign(page.window, { location }) });
  await settled();
  page.Tuti.open({ ask: true });
  loaded(page);
  const frameWindow = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  const asked = () => frameWindow.postMessage.mock.calls.filter(([data]) => (data as { type?: string }).type === "tuti:ask");
  page.message(frameWindow, { type: "tuti:ask-ready", href: "https://acme.example/de/widget" }, "https://acme.example");
  expect(asked()).toHaveLength(1);
  page.Tuti.close();
  // The reader switched to English: the next question waits for the English page, not the German one on its way out.
  location.pathname = "/help";
  page.Tuti.open({ ask: "How do I pay?" });
  expect(page.frame!.src).toBe("https://acme.example/widget");
  expect(asked()).toHaveLength(1);
  page.message(frameWindow, { type: "tuti:ask-ready", href: "https://acme.example/widget" }, "https://acme.example");
  expect(asked().at(-1)![0]).toEqual({ type: "tuti:ask", ask: "How do I pay?", turn: null });
});

test("a panel told nobody's signed in (no identify) before the portal's languages arrive still moves to the browser's language", async () => {
  let answer = () => {};
  const page = loadWidget({ latest: LANGUAGES, latestAfter: new Promise<void>((resolve) => (answer = resolve)), browserLanguages: ["de"], before: (page) => void inlineMount(page) });
  const inline = page.inlineFrames[0]!;
  page.message(inline.contentWindow, { type: "tuti:ready" });
  await settled();
  expect((inline.contentWindow as { postMessage: ReturnType<typeof vi.fn> }).postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: null }, "https://acme.tuti.example");
  answer();
  await settled();
  await settled();
  expect(inline.src).toBe("https://acme.tuti.example/de/widget?display=inline");
});

test("a panel asked a question before the portal's languages arrive keeps its page: the answer may be on its way", async () => {
  let answer = () => {};
  const page = loadWidget({ attributes: { "data-locale": "de" }, latest: LANGUAGES, latestAfter: new Promise<void>((resolve) => (answer = resolve)) });
  page.Tuti.open({ ask: "How do I pay?" });
  const frameWindow = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  // Hydrated (its load event still to come, an image slow): it listens, and takes the question.
  page.message(frameWindow, { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget" });
  expect(frameWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "tuti:ask", ask: "How do I pay?" }), "https://acme.tuti.example");
  answer();
  await settled();
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  // Its next page is in German.
  page.Tuti.open({ tab: "docs" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget?tab=docs");
});

test("a panel handed a token before the portal's languages arrive, its page still loading, still moves to the widget's language", async () => {
  let answer = () => {};
  const signedIn = tokenWith({ sub: "u1" });
  const page = loadWidget({
    settings: { identify: () => signedIn },
    latest: LANGUAGES,
    latestAfter: new Promise<void>((resolve) => (answer = resolve)),
    browserLanguages: ["de"],
    before: (page) => void inlineMount(page),
  });
  page.Tuti.open();
  for (const frame of [page.frame!, ...page.inlineFrames]) page.message(frame.contentWindow, { type: "tuti:ready" });
  await settled();
  expect((page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> }).postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: signedIn }, "https://acme.tuti.example");
  answer();
  await settled();
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  expect(page.inlineFrames.map((frame) => frame.src)).toEqual(["https://acme.tuti.example/de/widget?display=inline"]);
});

test("a token asked for by a page the panel has since left isn't handed to the page after it, even at the same address", async () => {
  const answers: ((token: string) => void)[] = [];
  const page = loadWidget({ settings: { identify: () => new Promise<string>((resolve) => answers.push(resolve)) }, latest: LANGUAGES, browserLanguages: ["en"] });
  await settled();
  page.Tuti.open();
  const floating = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(floating, { type: "tuti:ready" });
  await settled();
  // Away and back (Home again): the same address, another page.
  page.Tuti.open({ tab: "docs" });
  page.Tuti.open({ tab: "home" });
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  answers[0]!(tokenWith({ sub: "u1", locale: "de" }));
  await settled();
  expect(handedTo(floating)).toEqual([]);
  // Nor did its language count: the panel's still in English, and this browser keeps nothing.
  expect(page.stored.has("tuti:locale:acme")).toBe(false);
});

test("a panel asked a question before its page loaded keeps it when the token's language arrives: it gets the token there", async () => {
  const german = tokenWith({ sub: "u1", locale: "de" });
  const page = loadWidget({ settings: { identify: () => german }, latest: LANGUAGES, browserLanguages: ["en"] });
  await settled();
  page.Tuti.open({ ask: "How do I pay?" });
  const floating = page.frame!.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(floating, { type: "tuti:ask-ready", href: "https://acme.tuti.example/widget" });
  page.message(floating, { type: "tuti:ready" });
  await settled();
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
  expect(floating.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: german }, "https://acme.tuti.example");
});

test("an inline panel moved by the floating panel's token isn't handed its own answer on the page it left; its new page asks", async () => {
  const german = tokenWith({ sub: "u1", locale: "de" });
  const answers: ((token: string) => void)[] = [];
  const page = loadWidget({
    settings: { identify: () => new Promise<string>((resolve) => answers.push(resolve)) },
    latest: LANGUAGES,
    browserLanguages: ["en"],
    before: (page) => void inlineMount(page),
  });
  await settled();
  page.Tuti.open();
  const inline = page.inlineFrames[0]!;
  const inlineWindow = inline.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(page.frame!.contentWindow, { type: "tuti:ready" });
  page.message(inlineWindow, { type: "tuti:ready" });
  await settled();
  answers[0]!(german);
  await settled();
  expect(inline.src).toBe("https://acme.tuti.example/de/widget?display=inline");
  answers[1]!(german);
  await settled();
  expect(handedTo(inlineWindow)).toEqual([]);
  page.message(inlineWindow, { type: "tuti:ready" });
  await settled();
  answers.at(-1)!(german);
  await settled();
  expect(inlineWindow.postMessage).toHaveBeenCalledWith({ type: "tuti:identify", token: german }, "https://acme.tuti.example");
});

test("a token's locale the portal doesn't serve falls through to the browser's languages", async () => {
  const french = tokenWith({ sub: "u1", locale: "fr" });
  const page = loadWidget({ settings: { identify: () => french }, latest: LANGUAGES, browserLanguages: ["de-DE"] });
  await settled();
  page.Tuti.open();
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  page.message(page.frame!.contentWindow, { type: "tuti:ready" });
  await settled();
  expect(page.stored.get("tuti:locale:acme")).toBe("fr");
  expect(page.frame!.src).toBe("https://acme.tuti.example/de/widget");
  // The next page view, with French remembered: German still.
  const next = loadWidget({ settings: { identify: () => french }, latest: LANGUAGES, browserLanguages: ["de-DE"], before: (later) => later.stored.set("tuti:locale:acme", "fr") });
  await settled();
  next.Tuti.open();
  expect(next.frame!.src).toBe("https://acme.tuti.example/de/widget");
});

test("a token answered for an inline panel the page has removed meanwhile counts for nothing: neither its language nor the token", async () => {
  let answer: (token: string) => void = () => {};
  const page = loadWidget({
    settings: { identify: () => new Promise<string>((resolve) => (answer = resolve)) },
    latest: LANGUAGES,
    browserLanguages: ["en"],
    before: (page) => void inlineMount(page),
  });
  await settled();
  const inline = page.inlineFrames[0]!;
  const inlineWindow = inline.contentWindow as { postMessage: ReturnType<typeof vi.fn> };
  page.message(inlineWindow, { type: "tuti:ready" });
  await settled();
  const mount = inline.parent!;
  page.body.children.splice(page.body.children.indexOf(mount), 1);
  mount.parent = null;
  page.mutated();
  answer(tokenWith({ sub: "u1", locale: "de" }));
  await settled();
  expect(page.stored.has("tuti:locale:acme")).toBe(false);
  expect(handedTo(inlineWindow)).toEqual([]);
});

test("a token that isn't a whole compact JWT (no signature) carries no locale", async () => {
  const claims = Buffer.from(JSON.stringify({ sub: "u1", locale: "de" })).toString("base64url");
  const page = loadWidget({ settings: { identify: () => `header.${claims}` }, latest: LANGUAGES, browserLanguages: ["en"] });
  await settled();
  page.Tuti.open();
  page.message(page.frame!.contentWindow, { type: "tuti:ready" });
  await settled();
  expect(page.stored.has("tuti:locale:acme")).toBe(false);
  expect(page.frame!.src).toBe("https://acme.tuti.example/widget");
});
