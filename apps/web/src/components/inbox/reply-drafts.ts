import { useCallback, useSyncExternalStore } from "react";

export type Kind = "reply" | "note";
type Drafts = Record<Kind, string>;

/** A reply or note sent, till it's known to be saved. `id`: its `requestId`, so that sent again after a lost answer it's saved once. */
export type Sent = { id: string; kind: Kind; text: string };

type Entry = {
  drafts: Drafts;
  /** On their way, oldest first: out of the box. */
  going: Sent[];
  /** Back in the box, first in it, as they couldn't be sent, or as the page went before saying whether they were. */
  back: Sent[];
  /** Saved, as the page shows them, whatever their own answer says. */
  arrived: Set<string>;
  /** What's sent goes one after another, in the order written; one that fails takes those waiting behind it back with it. */
  last: Promise<unknown>;
  failures: number;
};

/**
 * What's written in each conversation's reply and note, by who's signed in (`<user>/<project>/<number>`): kept in the tab as
 * another page opens. What's sent and not yet saved is in the browser's storage too, so a reload or a crash finds it back in
 * the box: a text can be shown twice to its writer, never lost.
 */
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const NONE: Drafts = { reply: "", note: "" };

const STORED = "tuti-unsaved:";
const stored = (key: string, id = "") => `${STORED}${key}:${id}`;
/** One nobody came back for goes: it can hold a customer's details. */
const KEPT_MS = 7 * 24 * 60 * 60_000;
/** Storage off, or full: kept only while the page is open. */
const store = (change: (storage: Storage) => void) => {
  try {
    change(window.localStorage);
  } catch {}
};

/** The texts a box has back, then what's written after them. */
const joined = (texts: string[], rest: string) => [...texts, ...(rest ? [rest] : [])].join("\n\n");

function entry(key: string): Entry {
  const kept = entries.get(key);
  if (kept) {
    return kept;
  }
  const found: (Sent & { at: number })[] = [];
  store((storage) => {
    for (const name of Object.keys(storage)) {
      if (!name.startsWith(STORED)) {
        continue;
      }
      const sent = JSON.parse(storage.getItem(name)!) as Sent & { at: number };
      if (Date.now() - sent.at > KEPT_MS) {
        storage.removeItem(name);
      } else if (name.startsWith(stored(key))) {
        found.push(sent);
      }
    }
  });
  const back = found.sort((a, b) => a.at - b.at).map(({ id, kind, text }) => ({ id, kind, text }));
  const texts = (kind: Kind) => back.filter((sent) => sent.kind === kind).map((sent) => sent.text);
  const fresh: Entry = { drafts: { reply: joined(texts("reply"), ""), note: joined(texts("note"), "") }, going: [], back, arrived: new Set(), last: Promise.resolve(), failures: 0 };
  entries.set(key, fresh);
  return fresh;
}

/** Signed out: nothing they wrote stays in the browser. */
export const forgetAll = () => store((storage) => Object.keys(storage).forEach((name) => name.startsWith(STORED) && storage.removeItem(name)));

/** Known to be saved, or no longer theirs to send as it was: it needn't be found again. */
const forget = (key: string, gone: Sent[]) => store((storage) => gone.forEach(({ id }) => storage.removeItem(stored(key, id))));

function write(key: string, change: (drafts: Drafts) => Drafts) {
  const kept = entry(key);
  kept.drafts = change(kept.drafts);
  // Emptied (by hand, or sent another way): nothing in it is back any more.
  const gone = kept.back.filter(({ kind }) => !kept.drafts[kind]);
  kept.back = kept.back.filter((sent) => !gone.includes(sent));
  forget(key, gone);
  listeners.forEach((listener) => listener());
}

/**
 * What's back at the start of a box as it was sent, and what's written after it (past an empty line, as it was put back).
 * Changed since, or gone on with in place, it's a new text; but one of the `saved` is theirs already, whatever follows it.
 */
function split({ drafts, back }: Entry, kind: Kind, saved?: Set<string>): [Sent[], string] {
  let rest = drafts[kind];
  const as: Sent[] = [];
  for (const sent of back.filter((sent) => sent.kind === kind)) {
    const after = rest.startsWith(sent.text) && rest.slice(sent.text.length);
    if (after === false || (after && !after.startsWith("\n\n") && !(saved?.has(sent.id) && /^\s/.test(after)))) {
      break;
    }
    as.push(sent);
    rest = after.replace(/^\n\n|^\s/, "");
  }
  return [as, rest];
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useDrafts(key: string) {
  const drafts = useSyncExternalStore(subscribe, () => entry(key).drafts, () => NONE);
  return [drafts, useCallback((change: (drafts: Drafts) => Drafts) => write(key, change), [key])] as const;
}

/** crypto.randomUUID needs https, which a self-hosted server may not have. */
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Takes what's written out of the box, to send: what's back in it as it was first sent, each with its id, then the rest. */
export function takeOut(key: string, kind: Kind): Sent[] {
  const kept = entry(key);
  const [again, rest] = split(kept, kind);
  const going = [...again, ...(rest.trim() ? [{ id: newId(), kind, text: rest.trim() }] : [])];
  forget(key, kept.back.filter((sent) => sent.kind === kind && !again.includes(sent)));
  going.forEach((sent, i) => store((storage) => storage.setItem(stored(key, sent.id), JSON.stringify({ ...sent, at: Date.now() + i / 100 }))));
  kept.back = kept.back.filter((sent) => sent.kind !== kind);
  kept.going = [...kept.going, ...going];
  write(key, (drafts) => ({ ...drafts, [kind]: "" }));
  return going;
}

/**
 * Sends (`call`) once those before it have been answered: null when one of them failed, which this one then waits behind.
 * `sent`: one taken out of the box (takeOut), saved or back in it by this one's answer; without it, the box still has it.
 */
export function inTurn<Result extends { error?: string }>(key: string, call: () => Promise<Result>, sent?: Sent): Promise<{ result: Result; back: Kind[] } | null> {
  const kept = entry(key);
  const at = kept.failures;
  const answer = kept.last.then(async () => {
    if (kept.failures !== at) {
      return null;
    }
    const answered = await call();
    // Its answer was lost, but the page has it.
    const result = answered.error && sent && kept.arrived.has(sent.id) ? ({ ...answered, error: undefined } as Result) : answered;
    if (!result.error) {
      if (sent) {
        kept.going = kept.going.filter((other) => other !== sent);
        forget(key, [sent]);
      }
      return { result, back: [] };
    }
    kept.failures++;
    const back = kept.going;
    kept.going = [];
    kept.back = [...back, ...kept.back];
    // Before anything written since.
    write(key, (drafts) => {
      const box = (kind: Kind) => joined(back.filter((sent) => sent.kind === kind).map((sent) => sent.text), drafts[kind]);
      return { reply: box("reply"), note: box("note") };
    });
    return { result, back: back.map((sent) => sent.kind) };
  });
  kept.last = answer;
  return answer;
}

/** Whether any is on its way. */
export const isGoing = (key: string) => entry(key).going.length > 0;

/** The page has these saved (their ids): out of the box again, where one is back in it (`taken`, if any was). */
export function arrived(key: string, ids: string[], taken: () => void) {
  const kept = entry(key);
  ids.forEach((id) => kept.arrived.add(id));
  const gone = kept.back.filter(({ id }) => kept.arrived.has(id));
  if (gone.length === 0) {
    return;
  }
  const box = (kind: Kind) => {
    const [as, rest] = split(kept, kind, kept.arrived);
    return joined(as.filter((sent) => !gone.includes(sent)).map((sent) => sent.text), rest);
  };
  const drafts = { reply: box("reply"), note: box("note") };
  kept.back = kept.back.filter((sent) => !gone.includes(sent));
  forget(key, gone);
  write(key, () => drafts);
  taken();
}
