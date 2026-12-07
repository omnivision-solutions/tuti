"use client";

import { LockIcon, MonitorIcon, MoonIcon, SmartphoneIcon, SunIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, startTransition, useActionState, useCallback, useContext, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { COMMAND_MENU_NAVIGATE } from "@/lib/command-menu-event";
import { enterSaves, keepingFields } from "@/lib/forms";
import { CUSTOMIZE, PREVIEW_TOKEN_PARAM, PREVIEW_TTL_SECONDS } from "@/lib/portal-base";
import { isFromPortal, type PortalLook, PREVIEW_FRAME, type ToPortal, type WidgetLook } from "@/lib/portal-look";
import { cn } from "@/lib/utils";
import type { WidgetIcon } from "@/lib/widget-icons";
import type { FormState } from "@/server/form-state";

/** The widget's launcher and its panel's Home as the team is setting them, for Widget's preview. */
export type WidgetDraft = { label: string; color: string; position: "bottom-right" | "bottom-left"; icon: WidgetIcon; iconUrl: string | null } & WidgetLook;

/** The portal's search listing as the team is setting it, for SEO's preview (`image`: its address). */
export type SeoDraft = { title: string; description: string; image: string | null };

/** Changes not saved yet: to the portal's look (sent to the frame), to the widget's launcher, or to the search listing. */
export type Draft = Partial<PortalLook> & { widget?: WidgetDraft; seo?: SeoDraft };

/** A form of the section's that "Save changes" in the panel's header submits (see useCustomizeForm); a section may have several. */
/** `pending`: saving, or busy (an upload): "Save changes" waits. `saving`: its save is running. */
type SaveForm = { dirty: boolean; pending: boolean; saving: boolean };

/** What a Customize section's settings can ask of the preview beside them. */
type Preview = {
  /** Shows what's saved: a new frame (`version` counts them), and the page's settings as saved. */
  reload: () => void;
  version: number;
  draft: Draft;
  /** Merges a change not saved yet into the preview. */
  setDraft: (draft: Draft) => void;
  /** A form's state, by its id; null once it's gone. */
  register: (id: string, form: SaveForm | null) => void;
  /** While "Save changes" is saving one of the page's forms. */
  saving: boolean;
  /** Opens the portal's page `path` in the preview (a card's own page: PreviewShows). */
  show: (path: string) => void;
};

const PreviewContext = createContext<Preview>({ reload: () => {}, version: 0, draft: {}, setDraft: () => {}, register: () => {}, saving: false, show: () => {} });

/** The preview beside a Customize section's settings (a no-op anywhere else). */
export const usePreview = () => useContext(PreviewContext);

// Line breaks as a field holds them (\n), whatever the server stored.
const snapshotOf = (entries: Iterable<[string, FormDataEntryValue]>) =>
  JSON.stringify([...entries].map(([name, value]) => [name, typeof value === "string" ? value.replace(/\r\n?/g, "\n") : ""]));

/**
 * A Customize section's form: "Save changes" in the panel's header submits it (`save`, an action like
 * useActionState's), enabled once something in it differs from what was saved and while nothing is
 * `busy` (an upload); `toDraft` (when given) turns what's in it into a change for the preview, shown as
 * it's made. Spread `form` on the form. Fields set by code rather than typing say so with useFieldChanged.
 * `saved` (when given): what's saved, as the form's fields would hold it, in their order. It's what the form compares
 * with, and it follows fresh server data (a teammate's save in another tab), so the form needn't start again.
 */
export function useCustomizeForm({
  save,
  onSaved,
  toDraft,
  busy = false,
  saved,
  clearOnSave = [],
}: {
  save: (state: FormState, data: FormData) => Promise<FormState>;
  /** After a save that went through. */
  onSaved?: () => void;
  toDraft?: (data: FormData) => Draft;
  busy?: boolean;
  saved?: [name: string, value: string][];
  /** Fields emptied once a save goes through (secrets, saved and never shown again), as what's saved holds them. */
  clearOnSave?: string[];
}) {
  const id = useId();
  const ref = useRef<HTMLFormElement>(null);
  const { setDraft, register } = usePreview();
  const baseline = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const draftOf = useRef(toDraft);
  useEffect(() => {
    draftOf.current = toDraft;
  });

  const read = useCallback(() => {
    const form = ref.current;
    if (!form) {
      return;
    }
    const data = new FormData(form);
    const snapshot = snapshotOf(data);
    baseline.current ??= snapshot;
    setDirty(snapshot !== baseline.current);
    if (draftOf.current) {
      setDraft(draftOf.current(data));
    }
  }, [setDraft]);

  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, data) => {
    const result = await save(prev, data);
    if (!result.error) {
      for (const name of clearOnSave) {
        data.set(name, "");
        const field = ref.current?.elements.namedItem(name);
        if (field instanceof HTMLInputElement) {
          field.value = "";
        }
      }
      // What was sent is what's saved: a change made while it saved is still one to save.
      baseline.current = snapshotOf(data);
      read();
      onSaved?.();
    }
    return result;
  }, {});

  useEffect(() => {
    const form = ref.current;
    if (!form) {
      return;
    }
    // What's saved is the fields as the page was sent (their defaults), not what's in them now: typed before the page's
    // scripts ran, that's a change to save.
    const sent = form.cloneNode(true) as HTMLFormElement;
    sent.reset();
    baseline.current ??= snapshotOf(new FormData(sent));
    read();
    // As a transition: these listeners run before React's own for the event, and an urgent render here would
    // put a controlled field's old value back (the hex beside a colour) before its onChange saw the new one.
    const edited = () => startTransition(read);
    form.addEventListener("input", edited);
    form.addEventListener("change", edited);
    return () => {
      form.removeEventListener("input", edited);
      form.removeEventListener("change", edited);
    };
  }, [read]);
  const savedSnapshot = saved && snapshotOf(saved);
  useEffect(() => {
    if (savedSnapshot !== undefined) {
      baseline.current = savedSnapshot;
      read();
    }
  }, [savedSnapshot, read]);
  useEffect(() => register(id, { dirty, pending: pending || busy, saving: pending }), [register, id, dirty, pending, busy]);
  useEffect(() => () => register(id, null), [register, id]);

  const { onSubmit, ...submit } = keepingFields(action);
  return {
    state,
    /** While it saves. */
    pending,
    /** While its fields differ from what's saved. */
    dirty,
    form: {
      ...submit,
      id,
      ref,
      // Enter in a field saves, as "Save changes" would: a form with several fields and no button of its own doesn't
      // by itself (which Enter: `enterSaves`).
      onKeyDown: (event: React.KeyboardEvent<HTMLFormElement>) => {
        const field = event.target instanceof HTMLElement ? { tagName: event.target.tagName, type: event.target.getAttribute("type") ?? (event.target as HTMLInputElement).type } : null;
        if (!dirty || pending || busy || !enterSaves({ key: event.key, defaultPrevented: event.defaultPrevented, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, field)) {
          return;
        }
        event.preventDefault();
        event.currentTarget.requestSubmit();
      },
      // Saves trim what's typed: so does the form first, so what it shows (and counts as saved) is what's saved.
      onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
        for (const field of event.currentTarget.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type]), input[type="text"], input[type="url"], textarea')) {
          field.value = field.value.trim();
        }
        onSubmit(event);
      },
    },
  };
}

/** Tells a form (useCustomizeForm) that a field in `element` changed without anyone typing: after each change of `value`. */
export function useFieldChanged(element: React.RefObject<Element | null>, value: unknown) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    element.current?.dispatchEvent(new Event("change", { bubbles: true }));
  }, [element, value]);
}

const DEVICES = {
  desktop: { width: 1280, label: "Desktop", icon: MonitorIcon },
  phone: { width: 390, label: "Phone", icon: SmartphoneIcon },
} as const;
type Device = keyof typeof DEVICES;

const THEMES = {
  light: { label: "Light mode", icon: SunIcon },
  dark: { label: "Dark mode", icon: MoonIcon },
} as const;
type Theme = keyof typeof THEMES;

type Choices = { device: Device; setDevice: (device: Device) => void; theme: Theme | null; setTheme: (theme: Theme) => void };
const ChoicesContext = createContext<Choices | null>(null);

/** The preview's size and light or dark mode, kept as you move between Customize's sections (its layout holds them). */
export function PreviewChoices({ children }: { children: ReactNode }) {
  const [device, setDevice] = useState<Device>("desktop");
  const [theme, setTheme] = useState<Theme | null>(null);
  return <ChoicesContext value={{ device, setDevice, theme, setTheme }}>{children}</ChoicesContext>;
}

/**
 * A page of the portal's settings beside a preview of them: the preview's context (`provider`), the page's forms for
 * "Save changes" (`hasForms`, `dirty`, `pending`, `save`), and leaving with changes not saved asking first (`leaveDialog`,
 * rendered with the page; `title` names the page in it). PortalSettingsPane lays it out.
 */
export function usePreviewPage(title: string) {
  const router = useRouter();
  const [version, setVersion] = useState(0);
  const [draft, setDraftState] = useState<Draft>({});
  const [forms, setForms] = useState<Record<string, SaveForm>>({});
  const [leaving, setLeaving] = useState<string | null>(null);
  // A new object each time, so showing a page again after the frame left it opens it again.
  const [shown, setShown] = useState<{ path: string } | null>(null);
  const show = useCallback((path: string) => setShown({ path }), []);
  // The draft stays: once saved, it's what's saved (and the new frame gets it again when it opens).
  const reload = useCallback(() => {
    setVersion((v) => v + 1);
    router.refresh();
  }, [router]);
  const setDraft = useCallback((part: Draft) => setDraftState((current) => ({ ...current, ...part })), []);
  const register = useCallback(
    (id: string, next: SaveForm | null) =>
      setForms((current) => {
        const others = { ...current };
        delete others[id];
        return next ? { ...others, [id]: next } : others;
      }),
    [],
  );
  const dirty = Object.values(forms).some((form) => form.dirty);
  const pending = Object.values(forms).some((form) => form.pending);
  // "Save changes": every form of the page's with a change.
  const save = () => {
    for (const [id, form] of Object.entries(forms)) {
      if (form.dirty) {
        (document.getElementById(id) as HTMLFormElement | null)?.requestSubmit();
      }
    }
  };

  // Leaving with changes not saved: the browser asks on reloading or closing, we ask on the app's links.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank" || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
        return;
      }
      const url = new URL(link.href);
      // Another site, or this very page (its link in the menu): not leaving.
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setLeaving(`${url.pathname}${url.search}${url.hash}`);
    };
    // And on ⌘K's.
    const onNavigate = (event: Event) => {
      const href = (event as CustomEvent<string>).detail;
      const url = new URL(href, window.location.origin);
      // This very page: not leaving.
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return;
      }
      event.preventDefault();
      setLeaving(href);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    window.addEventListener(COMMAND_MENU_NAVIGATE, onNavigate);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(COMMAND_MENU_NAVIGATE, onNavigate);
    };
  }, [dirty]);

  const provider = (children: ReactNode) => <PreviewContext value={{ reload, version, draft, setDraft, register, saving: Object.values(forms).some((form) => form.saving), show }}>{children}</PreviewContext>;
  const leaveDialog = (
    <AlertDialog open={leaving !== null} onOpenChange={(open) => !open && setLeaving(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>Your changes to {title} aren&apos;t saved. Leaving drops them.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              const href = leaving;
              setForms({});
              setLeaving(null);
              if (href) {
                router.push(href);
              }
            }}
          >
            Leave
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { provider, leaveDialog, version, draft, shown, hasForms: Object.keys(forms).length > 0, dirty, pending, save };
}

/**
 * Opens the portal's page `path` in the preview once focus comes into `children` from outside them, on a press in
 * them (Safari doesn't focus a switch that's clicked), or when the page opens at a card in them or a link on it goes
 * there (Settings search's): a card about one of the portal's pages beside others (Help center's Article page beside its
 * Home).
 */
export function PreviewShows({ path, children }: { path: string; children: ReactNode }) {
  const { show } = usePreview();
  const box = useRef<HTMLDivElement>(null);
  // Opened on the address of a card in it (`#article-page`): its page from the start. A link on the page to one (Settings
  // search's, Enter's too) is the client's navigation, with no hashchange and no new mount: its click says so.
  useEffect(() => {
    const at = (url: URL) => {
      const card = url.pathname === window.location.pathname && url.hash && document.getElementById(url.hash.slice(1));
      if (card && box.current?.contains(card)) {
        show(path);
      }
    };
    at(new URL(window.location.href));
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (link instanceof HTMLAnchorElement) {
        at(new URL(link.href));
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [show, path]);
  return (
    <div
      ref={box}
      className="flex flex-col gap-4"
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          show(path);
        }
      }}
      onPointerDown={() => show(path)}
    >
      {children}
    </div>
  );
}

/** The portal in a frame: it says which page is open, and takes changes not saved yet and light or dark mode. */
export function PortalPreview({
  version,
  draft,
  shown,
  origin,
  path: firstPath,
  address,
  token,
}: {
  version: number;
  draft: Draft;
  /** A page to open (PreviewShows), unless it's open already. */
  shown?: { path: string } | null;
  origin: string;
  path: string;
  address: string;
  /** Reads the portal as the team member looking (the portal keeps it as a cookie). */
  token?: string;
}) {
  const { device, setDevice, theme, setTheme } = useContext(ChoicesContext)!;
  // The page open in the frame (for the address bar); a new frame (after a save) opens it again.
  // The token is a frame's too: each render of the page signs a new one, and a new address would reload the frame.
  // It lasts an hour (it's the portal's cookie for the frame): half way, the page is refreshed for a new one, and the
  // frame reopens with it at its page.
  const router = useRouter();
  const [path, setPath] = useState(firstPath);
  const [opened, setOpened] = useState({ version, path: firstPath, token, shown: 0 });
  if (opened.version !== version) {
    setOpened((current) => ({ ...current, version, path, token }));
  }
  const [wentTo, setWentTo] = useState(shown);
  if (shown !== wentTo) {
    setWentTo(shown);
    if (shown && shown.path !== path) {
      setPath(shown.path);
      // A new frame: the frame may still be at that address, left by a link inside it.
      setOpened((current) => ({ ...current, path: shown.path, shown: current.shown + 1 }));
    }
  }
  const tokenAt = useRef(0);
  // An Effect Event, so the timer goes by the token alone: the router can be a new object after a refresh,
  // and restarting then would date the token afresh, and the new one would never be taken.
  const renew = useEffectEvent(() => router.refresh());
  useEffect(() => {
    tokenAt.current = Date.now();
    const timer = setTimeout(renew, (PREVIEW_TTL_SECONDS * 1000) / 2);
    return () => clearTimeout(timer);
  }, [opened.token]);
  useEffect(() => {
    if (token !== opened.token && Date.now() - tokenAt.current >= (PREVIEW_TTL_SECONDS * 1000) / 2) {
      setOpened((current) => ({ ...current, path, token }));
    }
  }, [token, opened.token, path]);
  const [ready, setReady] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = box.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => entry && setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin === origin && event.source === frame.current?.contentWindow && isFromPortal(event.data)) {
        setPath(event.data.path);
        setReady((count) => count + 1);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  // Each change, and again whenever a page opens in the frame (it starts from what's saved).
  useEffect(() => {
    const target = frame.current?.contentWindow;
    if (!ready || !target) {
      return;
    }
    const look: Partial<PortalLook> = { ...draft };
    delete (look as Draft).widget;
    delete (look as Draft).seo;
    target.postMessage({ type: "tuti:look", look } satisfies ToPortal, origin);
    if (theme) {
      target.postMessage({ type: "tuti:theme", theme } satisfies ToPortal, origin);
    }
  }, [ready, draft, theme, origin]);

  // The page laid out at the device's width, scaled down to fit the frame.
  const { width } = DEVICES[device];
  const scale = size.width ? Math.min(1, size.width / width) : 1;
  const query = new URLSearchParams({ [CUSTOMIZE.param]: CUSTOMIZE.value, ...(opened.token && { [PREVIEW_TOKEN_PARAM]: opened.token }) });
  const src = `${origin}${opened.path}${opened.path.includes("?") ? "&" : "?"}${query}`;
  const page = path.replace(/[?#].*$/, "");

  return (
    <div className="flex min-h-[36rem] min-w-0 flex-1 flex-col gap-3 bg-muted/40 p-4 @min-[61rem]/app:min-h-0">
      <div className="flex justify-end gap-3">
        <Toggle label="Preview mode" options={THEMES} value={theme} onChange={setTheme} />
        <Toggle label="Preview size" options={DEVICES} value={device} onChange={setDevice} />
      </div>
      <div className={cn("mx-auto flex w-full flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-sm", device === "phone" && "max-w-[392px]")}>
        <div className="flex h-9 shrink-0 items-center gap-3 border-b px-3">
          <span aria-hidden className="flex gap-1.5">
            {[0, 1, 2].map((dot) => (
              <span key={dot} className="size-2.5 rounded-full bg-muted-foreground/25" />
            ))}
          </span>
          <span className="mx-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <LockIcon className="size-3 shrink-0" />
            <span className="truncate">{`${address}${page === "/" ? "" : page}`.replace(/^https?:\/\//, "")}</span>
          </span>
        </div>
        <div ref={box} className="relative flex-1 overflow-hidden">
          {size.width > 0 && (
            <iframe
              ref={frame}
              // A new frame for each saved change, so it shows it.
              key={`${version}-${opened.shown}`}
              title="Portal preview"
              name={PREVIEW_FRAME}
              src={src}
              className="absolute top-0 left-0 origin-top-left border-0 bg-background"
              style={{ width, height: size.height / scale, transform: `scale(${scale})` }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function Toggle<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<T, { label: string; icon: typeof SunIcon }>;
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1">
      {(Object.keys(options) as T[]).map((key) => {
        const { label: name, icon: Icon } = options[key];
        return (
          <button
            key={key}
            type="button"
            aria-label={name}
            aria-pressed={value === key}
            onClick={() => onChange(key)}
            className={buttonVariants({ variant: value === key ? "secondary" : "ghost", size: "icon-sm" })}
          >
            <Icon />
          </button>
        );
      })}
    </div>
  );
}

/** One part of a Customize section's settings, in a box of its own: a title, a line on what it's for, then its fields. */
export function CustomizeSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  // Not a labelled region: its title is often its one field's label too ("Favicon").
  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="font-semibold">
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}
