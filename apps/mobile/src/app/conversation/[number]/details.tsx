import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, ActivityIndicator, BackHandler, type HostInstance, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { getConversation } from "~/lib/conversation";
import { ApiError } from "~/lib/api";
import {
  type Activity,
  type ActivityEvent,
  type ActivityFilter,
  activityTime,
  type Assignee,
  type Change,
  dayOf,
  getActivity,
  getAssignees,
  getPerson,
  getTriage,
  holdTriage,
  isSnoozed,
  type Person,
  POST_STATUS,
  screenKey,
  showTriage,
  snoozeChoices,
  snoozeTime,
  STATUS_WORDS,
  statusWords,
  subscribeTriage,
  triageChanges,
  updateConversation,
} from "~/lib/details";
import { lookAt } from "~/lib/notifications";
import { activityKey, cached, cacheGeneration, isOffline, keep, offlineNote, useMinutes } from "~/lib/offline";
import { useClient, useSession } from "~/lib/session";
import { type Colors, useColors } from "~/lib/theme";

const IOS = Platform.OS === "ios";
/** How long the sheet waits, busy, for its read after Report spam or Not spam. */
export const REREAD_MS = 10_000;

type Pane = "details" | "assign" | "snooze" | "spam";

// The sheet over a conversation (its header opens it): who it's with, as the web's panel shows them, assigning,
// snoozing, closing, priority and spam, and its Activity. iOS's sheet, Android's bottom sheet (`_layout.tsx` sets its sizes).
export default function Details() {
  const { number: param } = useLocalSearchParams<{ number: string }>();
  const number = Number(param);
  const colors = useColors();
  const client = useClient();
  const { session } = useSession();
  const key = screenKey(session!, number);
  // The conversation's still what's on screen: its notifications don't show over its details either.
  const project = session?.project;
  useFocusEffect(useCallback(() => (project ? lookAt({ project, number }) : undefined), [project, number]));
  const triage = useSyncExternalStore(subscribeTriage, () => getTriage(key));
  const [person, setPerson] = useState<Person | null>(null);
  const [assignees, setAssignees] = useState<Assignee[] | null>(null);
  // Why something didn't load (who it's with, its status, the team), in the server's words: Try again loads it all.
  const [failures, setFailures] = useState<{ person?: string; conversation?: string; team?: string }>({});
  const failure = (part: "person" | "conversation" | "team", why: string | null) => setFailures((now) => ({ ...now, [part]: why ?? undefined }));
  // The status's failure only while there's none: it may come from the screen under it since.
  const error = failures.person ?? (triage ? undefined : failures.conversation) ?? failures.team ?? null;
  const [pane, setPane] = useState<Pane>("details");
  const [busy, setBusy] = useState(false);
  // Why the latest change didn't happen, in the server's words.
  const [failed, setFailed] = useState<string | null>(null);
  // What the latest change left in place, in the server's words (Not spam's: a domain that stays blocked, say).
  const [notice, setNotice] = useState<string | null>(null);
  // Report spam's ticks: back to these each time it opens; a report that failed leaves them as they were, to try again.
  const [blockSender, setBlockSender] = useState(true);
  const [blockDomain, setBlockDomain] = useState(false);

  useEffect(() => holdTriage(key), [key]);
  const load = useCallback(() => {
    getPerson(client, number).then(
      (loaded) => {
        setPerson(loaded);
        failure("person", null);
      },
      (e: Error) => failure("person", e.message),
    );
    getAssignees(client).then(
      (loaded) => {
        setAssignees(loaded);
        failure("team", null);
      },
      (e: Error) => failure("team", e.message),
    );
    // Its status: the screen under it keeps that current (its fetches, the live stream). Opened by a link, or before the
    // screen's fetch has answered, the sheet fetches it.
    if (!getTriage(key)) {
      const since = triageChanges(key);
      getConversation(client, number).then(
        (loaded) => {
          showTriage(key, loaded, since);
          failure("conversation", null);
        },
        (e: Error) => failure("conversation", e.message),
      );
    }
  }, [client, number, key]);
  useEffect(load, [load]);

  // Back on the details from a list (a choice, Back, Android's back): a screen reader's focus goes to the row that opened
  // it, as the control it was on is gone.
  const assignRow = useRef<HostInstance>(null);
  const snoozeRow = useRef<HostInstance>(null);
  const spamRow = useRef<HostInstance>(null);
  // Handed back here: its row goes (it's the AI's now), so a screen reader's focus moves to the Status, which says so.
  const statusRow = useRef<HostInstance>(null);
  const handedBack = useRef(false);
  const handledBy = triage?.handledBy;
  useEffect(() => {
    if (handedBack.current && handledBy === "ai" && statusRow.current) {
      handedBack.current = false;
      AccessibilityInfo.sendAccessibilityEvent(statusRow.current, "focus");
    }
  }, [handledBy]);
  const last = useRef<Pane>("details");
  useEffect(() => {
    const from = last.current;
    last.current = pane;
    const row = pane === "details" ? { assign: assignRow, snooze: snoozeRow, spam: spamRow, details: null }[from]?.current : null;
    if (row) {
      AccessibilityInfo.sendAccessibilityEvent(row, "focus");
    }
  }, [pane]);

  // A list in place of the details: Android's back returns to them, rather than closing the sheet.
  useEffect(() => {
    if (pane === "details") {
      return;
    }
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setPane("details");
      return true;
    });
    return () => subscription.remove();
  }, [pane]);

  // VoiceOver has no live regions: said when it changes (TalkBack reads the live region).
  useEffect(() => {
    if (IOS && (failed || error)) {
      AccessibilityInfo.announceForAccessibility((failed ?? error)!);
    }
  }, [failed, error]);

  const change = async (body: Change, done: string) => {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailed(null);
    setNotice(null);
    // Marked before it's sent, as Take over does: a fetch may show the AI has it before the update answers.
    handedBack.current = "handledBy" in body && body.handledBy === "ai";
    try {
      const answered = await updateConversation(client, number, body);
      // An update's answer doesn't say whether Hand back is offered: kept as it was shown, but where who has it, or spam,
      // changed (never offered in Spam; the server's to say again after either).
      showTriage(key, "handledBy" in body || "spam" in body ? answered : { ...answered, handBack: getTriage(key)?.handBack });
      setPane("details");
      setNotice(answered.notice ?? null);
      AccessibilityInfo.announceForAccessibility(answered.notice ? `${done}. ${answered.notice}` : done);
      // Marked or unmarked, what Report spam can block and Not spam undo has changed: read again (the answer doesn't say),
      // still busy, so no other change answers first and has the read dropped; for REREAD_MS at most, as the change is done.
      if ("spam" in body) {
        const since = triageChanges(key);
        await Promise.race([
          getConversation(client, number).then(
            (loaded) => showTriage(key, loaded, since),
            () => {},
          ),
          new Promise((resolve) => setTimeout(resolve, REREAD_MS)),
        ]);
      }
    } catch (e) {
      handedBack.current = false;
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const you = assignees?.find((a) => a.you);
  const assignee = triage?.assignee;
  const assignedToYou = !!assignee && assignee.email.toLowerCase() === you?.email.toLowerCase();
  const canSnooze = !!triage && triage.status !== "closed" && !triage.spam;
  const snoozed = !!triage && isSnoozed(triage);
  const background = IOS ? colors.page : colors.card;
  // What Report spam can block too, for an owner or admin: then it asks first, with Block sender ticked.
  const offers = triage?.reportSpam;
  const asks = !!(offers?.blockSender || offers?.blockDomain);
  const report = () => {
    // The domain's rule covers its addresses: with both ticked, only the domain is blocked (the one rule Not spam removes).
    const blocked = blockDomain && offers?.blockDomain ? offers.blockDomain : blockSender && offers?.blockSender ? offers.blockSender : null;
    const blocks = !blocked ? {} : blocked === offers?.blockDomain ? { blockDomain: true as const } : { blockSender: true as const };
    void change({ spam: true, ...blocks }, blocked ? `Marked as spam, and blocked ${blocked}` : "Marked as spam");
  };

  // A list (assign, snooze) in place of the details, which stay mounted, hidden, so what they hold (the Activity's tab,
  // its pages, whether it's offline) is there on coming back.
  let list: ReactNode = null;
  if (pane === "assign") {
    list = (
      <Choices title="Assign" colors={colors} background={background} busy={busy} failed={failed} onBack={() => setPane("details")}>
        {(assignees ?? []).map((a) => {
          const chosen = assignee?.email.toLowerCase() === a.email.toLowerCase();
          return (
            <Choice
              busy={busy}
              key={a.email}
              label={a.you ? "You" : a.name}
              detail={a.you ? a.name : undefined}
              chosen={chosen}
              colors={colors}
              onPress={() => (chosen ? setPane("details") : void change({ assignee: a.email }, a.you ? "Assigned to you" : `Assigned to ${a.name}`))}
            />
          );
        })}
        <Choice busy={busy} label="Unassigned" chosen={!assignee} colors={colors} onPress={() => (!assignee ? setPane("details") : void change({ assignee: null }, "Unassigned"))} />
      </Choices>
    );
  }
  if (pane === "snooze") {
    list = (
      <Choices title="Snooze" colors={colors} background={background} busy={busy} failed={failed} onBack={() => setPane("details")}>
        {snoozeChoices().map(({ label, at }) => (
          <Choice busy={busy} key={label} label={label} colors={colors} onPress={() => void change({ snoozedUntil: at.toISOString() }, `Snoozed till ${snoozeTime(at)}`)} />
        ))}
        {snoozed && <Choice busy={busy} label="Wake now" colors={colors} onPress={() => void change({ snoozedUntil: null }, "Back in the inbox")} />}
      </Choices>
    );
  }

  if (pane === "spam") {
    list = (
      <Choices
        title="Report spam"
        intro="Move this conversation to spam. Optionally block future messages:"
        after={<Row label="Report spam" busy={busy} action danger colors={colors} onPress={report} />}
        colors={colors}
        background={background}
        busy={busy}
        failed={failed}
        onBack={() => setPane("details")}
      >
        {offers?.blockSender && <Choice checkbox busy={busy} label="Block sender" detail={offers.blockSender} chosen={blockSender} colors={colors} onPress={() => setBlockSender(!blockSender)} />}
        {offers?.blockDomain && <Choice checkbox busy={busy} label="Block domain" detail={offers.blockDomain} chosen={blockDomain} colors={colors} onPress={() => setBlockDomain(!blockDomain)} />}
      </Choices>
    );
  }

  // As the web's card: writing without an account, named as the user with their address (`maybe`), with their id,
  // groups and properties, and a pill when the writer isn't known to be them.
  const name = person ? (person.maybe?.name ?? person.name ?? person.email ?? "Unknown") : "";
  const pill = person?.maybe ? "Not signed in" : person && !person.verified && person.email ? "Not verified" : null;
  const shownId = person ? (person.account ? person.id : (person.maybe?.id ?? null)) : null;
  const shownGroups = person ? (person.maybe?.groups ?? person.groups) : [];
  const shownProperties = person ? (person.maybe?.properties ?? person.properties) : [];
  return (
    <>
      {list}
      <ScrollView style={[{ backgroundColor: background }, list !== null && styles.hidden]} contentContainerStyle={styles.sheet}>
        {person ? (
          <View style={styles.who}>
            <View style={[styles.avatar, person.account ? { backgroundColor: colors.soft } : [styles.avatarDashed, { borderColor: colors.onNote }]]}>
              <Text style={[styles.avatarText, { color: person.account ? colors.onSoft : colors.muted }]}>{name.slice(0, 1).toUpperCase()}</Text>
            </View>
            <View style={styles.whoText}>
              <View style={styles.nameLine}>
                {/* Named by their address: it's the one to copy (a long press), as the line under a name is. */}
                <Text style={[styles.name, styles.nameText, { color: colors.text }]} accessibilityRole="header" selectable={name === person.email}>
                  {name}
                </Text>
                {pill && (
                  // As every state pill: a tint, a dot, sentence case.
                  <View style={[styles.pill, { backgroundColor: colors.note }]}>
                    <View style={[styles.pillDot, { backgroundColor: colors.onNote }]} />
                    <Text style={[styles.pillText, { color: colors.onNote }]}>{pill}</Text>
                  </View>
                )}
              </View>
              {person.email && person.email !== name && (
                <Text style={[styles.detail, { color: colors.muted }]} selectable>
                  {person.email}
                </Text>
              )}
            </View>
          </View>
        ) : (
          !error && (
            <Text style={[styles.detail, styles.loading, { color: colors.muted }]} accessibilityLiveRegion="polite">
              Loading…
            </Text>
          )
        )}
        {error && (
          <View style={styles.loading}>
            <Text style={[styles.detail, { color: colors.error, textAlign: "center" }]} accessibilityLiveRegion="polite">
              {error}
            </Text>
            <TextButton label="Try again" colors={colors} onPress={load} />
          </View>
        )}
        {person && (
          <View style={styles.notes}>
            {person.blocked && (
              <Note colors={colors}>
                {person.bounced ? "Their address doesn't take email, so replies aren't emailed to it any more." : "Marked your email as spam, so replies aren't emailed to them any more."}
              </Note>
            )}
            {shownGroups.length > 0 && (
              <View style={styles.groups}>
                {shownGroups.map((group) => (
                  <Text key={group.key} style={[styles.group, { backgroundColor: colors.secondary, color: colors.text }]}>
                    {group.name}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}

        <Group title="Conversation" colors={colors}>
          <Row
            ref={assignRow}
            label="Assignee"
            busy={busy}
            value={assignee ? `${assignee.name}${assignedToYou ? " (you)" : ""}` : triage ? "Unassigned" : ""}
            colors={colors}
            // Once who has it is known: the list marks them.
            onPress={triage && assignees && assignees.length > 0 ? () => setPane("assign") : undefined}
          />
          <Row ref={statusRow} label="Status" value={triage ? statusWords(triage) : ""} dot={triage && (statusWords(triage) === STATUS_WORDS.open ? colors.onNote : colors.muted)} colors={colors} />
          <Row
            ref={snoozeRow}
            label="Snooze"
            busy={busy}
            value={!triage ? "" : snoozed ? `Snoozed till ${snoozeTime(new Date(triage.snoozedUntil!))}` : "Not snoozed"}
            colors={colors}
            onPress={canSnooze ? () => setPane("snooze") : undefined}
          />
          {triage && (
            <Row
              label={triage.status === "closed" ? "Reopen" : "Close"}
              busy={busy}
              action
              colors={colors}
              onPress={() => void (triage.status === "closed" ? change({ status: "open" }, "Reopened") : change({ status: "closed" }, "Closed"))}
            />
          )}
          {triage && (
            <Row
              label={triage.priority ? "Not priority" : "Mark priority"}
              busy={busy}
              action
              colors={colors}
              onPress={() => void change({ priority: !triage.priority }, triage.priority ? "No longer priority" : "Marked priority")}
            />
          )}
          {/* Only where the server offers it (conversations.get's `handBack`): the team's, nobody waiting, the AI able to answer. */}
          {triage?.handBack && (
            <Row label="Hand back to the AI" busy={busy} action colors={colors} onPress={() => void change({ handledBy: "ai", ifNobodyWaits: true }, "Handed back to the AI")} />
          )}
          {triage && (
            <Row
              ref={spamRow}
              label={triage.spam ? (triage.notSpam?.unblocks ? `Not spam, and unblock ${triage.notSpam.unblocks}` : "Not spam") : asks ? "Report spam…" : "Report spam"}
              busy={busy}
              action
              danger={!triage.spam}
              colors={colors}
              onPress={() => {
                if (triage.spam) {
                  void change({ spam: false }, "Moved back to the inbox");
                } else if (asks) {
                  setBlockSender(true);
                  setBlockDomain(false);
                  setFailed(null);
                  setPane("spam");
                } else {
                  void change({ spam: true }, "Marked as spam");
                }
              }}
            />
          )}
          {/* An owner's or admin's, on one a block rule filed: Not spam that removes the rule too. */}
          {triage?.spam && triage.notSpam?.removesRule && (
            <Row
              label="Not spam, and remove the rule"
              busy={busy}
              action
              colors={colors}
              onPress={() =>
                void change({ spam: false, removeRule: true }, "Moved back to the inbox").then(() => {
                  // Out of Spam, this row goes: a screen reader's focus moves to the one above, which stays (Report spam now).
                  if (!getTriage(key)?.spam && spamRow.current) {
                    AccessibilityInfo.sendAccessibilityEvent(spamRow.current, "focus");
                  }
                })
              }
            />
          )}
        </Group>
        {busy && <ActivityIndicator style={styles.busy} color={colors.muted} />}
        {notice && <Text style={[styles.detail, styles.pad, { color: colors.muted }]}>{notice}</Text>}
        {failed && (
          <Text style={[styles.detail, styles.pad, { color: colors.error }]} accessibilityLiveRegion="polite">
            {failed}
          </Text>
        )}

        {person && (shownId || shownProperties.length > 0) && (
          <Group title="Properties" colors={colors}>
            {shownId && <Row label="ID" value={shownId} selectable colors={colors} />}
            {shownProperties.map((property) => (
              <Row key={property.key} label={property.label} value={property.text} colors={colors} />
            ))}
          </Group>
        )}
        {person?.account && (
          <>
            <Group title="Posts" count={person.postCount} colors={colors}>
              {person.posts.length === 0 ? <Empty text="No posts." colors={colors} /> : person.posts.map((post) => <Row key={post.number} label={post.title} value={POST_STATUS[post.status]} colors={colors} />)}
            </Group>
            <Group title="Votes" count={person.voteCount} colors={colors}>
              {person.votes.length === 0 ? (
                <Empty text="No votes on others' posts." colors={colors} />
              ) : (
                person.votes.map((post) => <Row key={post.number} label={post.title} value={POST_STATUS[post.status]} colors={colors} />)
              )}
            </Group>
          </>
        )}
        {person && (
          <Group title="Other conversations" count={person.conversationCount} colors={colors}>
            {person.conversations.length === 0 ? (
              <Empty text="None." colors={colors} />
            ) : (
              person.conversations.map((other) => (
                <Pressable
                  key={other.number}
                  onPress={() => {
                    router.back();
                    router.push(`/conversation/${other.number}`);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${other.subject}, #${other.number}, ${STATUS_WORDS[other.status]}, ${dayOf(other.lastMessageAt)}`}
                  accessibilityHint={other.line ?? undefined}
                  android_ripple={{ color: colors.border }}
                  style={({ pressed }) => [styles.other, IOS && pressed && { backgroundColor: colors.secondary }]}
                >
                  <Text style={[styles.meta, { color: colors.muted }]}>
                    {dayOf(other.lastMessageAt)} · {STATUS_WORDS[other.status]} · #{other.number}
                  </Text>
                  <Text style={[styles.otherSubject, { color: colors.text }]}>{other.subject}</Text>
                  {other.line && (
                    <Text style={[styles.meta, { color: colors.muted }]} numberOfLines={1}>
                      {other.line}
                    </Text>
                  )}
                </Pressable>
              ))
            )}
          </Group>
        )}
        {/* Another conversation's details (a link while open): its own Activity, from the start. */}
        <ActivitySection key={number} number={number} triage={triage} colors={colors} />
      </ScrollView>
    </>
  );
}

const FILTERS: { key: ActivityFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "workflows", label: "Workflows" },
  { key: "people", label: "People" },
];
const EMPTY: Record<ActivityFilter, string> = { all: "Nothing yet.", workflows: "No workflow has run yet.", people: "Nobody has changed anything yet." };

/** Each row's dot by who did it, as the web's: workflows and built-in steps blue, the spam filter green, the AI violet, a teammate or key orange, the person and Tuti grey. */
const dotOf = (actor: ActivityEvent["actor"], colors: Colors) =>
  ({ workflow: colors.faces[4], spam_filter: colors.primary, ai: colors.faces[5], teammate: colors.onNote, api_key: colors.onNote, user: colors.muted, tuti: colors.border })[actor];

/**
 * The conversation's Activity (docs/plan.md, Inbox automation, W16 and W17), from `conversations.activity`: newest first,
 * All, Workflows and People, and Show earlier. All's newest page is kept for reading offline; with no connection it's
 * shown as kept, saying so. Read again, as far back as shown, whenever the conversation's status changes (a change made
 * here, or the screen under it fetching it anew). A server from before W16 has none: the section isn't shown.
 */
export function ActivitySection({ number, triage, colors }: { number: number; triage: ReturnType<typeof getTriage>; colors: Colors }) {
  const client = useClient();
  const { session } = useSession();
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [pages, setPages] = useState<Activity[] | null>(null);
  const [loading, setLoading] = useState(false);
  // Why the latest load didn't happen, in the server's words, and Try again's load.
  const [failed, setFailed] = useState<{ why: string; retry: () => void } | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [now] = useMinutes();
  // The newest load wins; one answering late is dropped.
  const asked = useRef(0);
  // The tab last asked for (shown, or still loading).
  const wanted = useRef<ActivityFilter>("all");
  // Show earlier is loading: a reload meanwhile reads its page too (it isn't cut at the oldest row shown).
  const paging = useRef(false);
  // The oldest row shown, and whether what's shown is said to be offline: for the reloads below.
  const oldest = useRef<string | undefined>(undefined);
  const offline = useRef(false);
  // When what's shown last came from the server: offline, it stays, said to be offline since then.
  const loadedAt = useRef<number | null>(null);
  const shown = useRef(0);
  // Show earlier: the first of the earlier rows takes a screen reader's focus once they're in.
  const focusOn = useRef<string | null>(null);
  const rows = useRef(new Map<string, HostInstance>());

  const load = useCallback(
    /** `until`: a reload's answer is cut after that row (the oldest shown), so it shows what was shown and anything new above it. */
    function load(to: ActivityFilter, before?: string, limit?: number, until?: string) {
      const ask = ++asked.current;
      if (!before) {
        wanted.current = to;
      }
      paging.current = !!before;
      const since = cacheGeneration();
      const key = activityKey(session!, number);
      setLoading(true);
      getActivity(client, number, to, { before, limit }).then(
        (page) => {
          if (ask !== asked.current) {
            return;
          }
          paging.current = false;
          setLoading(false);
          setFilter(to);
          const end = until ? page.events.findIndex((event) => event.id === until) : -1;
          const cut = end >= 0 && end < page.events.length - 1 ? { events: page.events.slice(0, end + 1), next: until! } : page;
          setPages((loaded) => (before ? [...(loaded ?? []), cut] : [cut]));
          focusOn.current = before ? (page.events[0]?.id ?? null) : null;
          setFailed(null);
          // An earlier page says nothing of the newest rows: shown as kept, they're still said to be.
          if (!before) {
            setSavedAt(null);
            loadedAt.current = Date.now();
          }
          if (to === "all" && !before) {
            keep(key, { ...page, events: page.events.slice(0, 20), next: page.events.length > 20 ? page.events[19].id : page.next }, since, session!.owner);
          }
        },
        (e: Error) => {
          if (ask !== asked.current) {
            return;
          }
          paging.current = false;
          setLoading(false);
          if (e instanceof ApiError && e.status === 404) {
            setUnknown(true);
            return;
          }
          const saved = isOffline(e) && to === "all" && !before ? cached<Activity>(key, session!.owner) : null;
          if (isOffline(e) && !before && loadedAt.current !== null && filter === to) {
            setSavedAt(loadedAt.current);
            setFailed(null);
          } else if (saved) {
            setFilter("all");
            setPages([saved.data]);
            setSavedAt(saved.at);
            setFailed(null);
          } else {
            setFailed({ why: e.message, retry: () => load(to, before, limit, until) });
          }
        },
      );
    },
    [client, number, session, filter],
  );

  // The tab last chosen, read again as far back as it's shown: a page more than shown, cut at the oldest row shown, so
  // new rows above don't push shown ones behind Show earlier.
  // ponytail: a reload keeps up to 100 rows; someone who paged past 100 goes back to the newest 100 (Show earlier goes on
  // from there). Paging a reload past 100 if anyone reads that far back.
  const reload = () => {
    const to = wanted.current;
    const far = to === filter && shown.current > 0 ? shown.current + 20 : 0;
    load(to, undefined, far > 20 ? Math.min(far, 100) : undefined, to === filter && !paging.current ? oldest.current : undefined);
  };

  // On opening, and whenever the conversation's status changes (its fields, not a fetch bringing them as they were): as
  // far back as it's shown, in the tab last chosen (one still loading too, so its tap isn't lost). Its first status
  // after none (the sheet's own fetch, opened by a link) is no change: the opening's load already has it. While it's
  // shown offline, any fetch of the conversation (the screen under it, back online) reads it again.
  const changed = triage && JSON.stringify([triage.status, triage.assignee?.email ?? null, triage.spam, triage.snoozedUntil, triage.handledBy ?? null, triage.priority ?? null]);
  // The last status seen (none yet: null), and whether the opening's load has run.
  const lastChanged = useRef<string | null>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) {
      // No status now, or the one last seen (back after none): nothing changed. The first one seen: the opening's load has it.
      if (changed === null) {
        return;
      }
      const same = changed === lastChanged.current;
      const first = lastChanged.current === null;
      lastChanged.current = changed;
      if ((same || first) && !offline.current) {
        return;
      }
    } else {
      opened.current = true;
      lastChanged.current = changed;
    }
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the conversation changed (or was fetched, offline)
  }, [triage]);

  const seen = new Set<string>();
  const events = (pages ?? []).flatMap((page) => page.events).filter((event) => !seen.has(event.id) && !!seen.add(event.id));
  const next = pages?.at(-1)?.next ?? null;
  shown.current = events.length;
  oldest.current = events.at(-1)?.id;
  offline.current = savedAt !== null;

  useEffect(() => {
    const row = focusOn.current && rows.current.get(focusOn.current);
    focusOn.current = null;
    if (row) {
      AccessibilityInfo.sendAccessibilityEvent(row, "focus");
    }
  }, [pages]);

  useEffect(() => {
    if (IOS && failed) {
      AccessibilityInfo.announceForAccessibility(failed.why);
    }
  }, [failed]);
  useEffect(() => {
    if (IOS && savedAt !== null) {
      AccessibilityInfo.announceForAccessibility(offlineNote(savedAt));
    }
  }, [savedAt]);

  if (unknown) {
    return null;
  }
  return (
    <Group title="Activity" colors={colors}>
      <View style={styles.filters} accessibilityRole="tablist" accessibilityLabel="Show">
        {FILTERS.map((option) => {
          const chosen = filter === option.key;
          return (
            <Pressable
              key={option.key}
              // Any time, a load running or not: the newest asked for wins.
              // The tab shown, offline: read again as far back as it's shown (the connection may be back).
              onPress={() => (option.key !== wanted.current ? load(option.key) : savedAt !== null && reload())}
              accessibilityRole="tab"
              accessibilityState={{ selected: chosen, busy: loading }}
              hitSlop={4}
              style={[styles.filter, { borderColor: chosen ? colors.primary : colors.border, backgroundColor: chosen ? colors.soft : "transparent" }]}
            >
              <Text style={[styles.filterText, { color: chosen ? colors.onSoft : colors.text }]}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {savedAt !== null && (
        <Text style={[styles.meta, styles.activityNote, { color: colors.muted }]} accessibilityLiveRegion="polite">
          {offlineNote(savedAt, now)}
        </Text>
      )}
      {failed && (
        <View style={styles.activityNote}>
          <Text style={[styles.meta, { color: colors.error }]} accessibilityLiveRegion="polite">
            {failed.why}
          </Text>
          <TextButton label="Try again" colors={colors} onPress={failed.retry} />
        </View>
      )}
      {pages === null ? (
        !failed && <Empty text="Loading…" colors={colors} />
      ) : events.length === 0 ? (
        <Empty text={EMPTY[filter]} colors={colors} />
      ) : (
        events.map((event) => (
          <View
            key={event.id}
            ref={(row) => {
              if (row) {
                rows.current.set(event.id, row);
              } else {
                rows.current.delete(event.id);
              }
            }}
            accessible
            // Read as one: the sentence, when and its detail, then each workflow a run checked.
            accessibilityLabel={[`${event.who ? `${event.who} ` : ""}${event.text}`, activityTime(event.createdAt, new Date(now)), event.detail, ...event.workflows.map((w) => `${w.name}: ${w.what}`)]
              .filter(Boolean)
              .join(", ")}
            style={styles.event}
          >
            <View style={[styles.eventDot, { backgroundColor: dotOf(event.actor, colors) }]} />
            <View style={styles.eventText}>
              <Text style={[styles.meta, { color: colors.text }]}>
                {event.who && <Text style={styles.whoDid}>{event.who}</Text>}
                {event.who && " "}
                {event.text}
              </Text>
              <Text style={[styles.meta, { color: colors.muted }]}>
                {activityTime(event.createdAt, new Date(now))}
                {event.detail && ` · ${event.detail}`}
              </Text>
              {event.workflows.length > 0 && (
                <View style={[styles.workflows, { backgroundColor: colors.secondary }]}>
                  {event.workflows.map((workflow, i) => (
                    <Text key={i} style={[styles.meta, { color: colors.muted }]}>
                      <Text style={{ color: colors.text }}>{workflow.name}</Text> · {workflow.what}
                    </Text>
                  ))}
                </View>
              )}
            </View>
          </View>
        ))
      )}
      {next && pages && !failed && (
        <View style={styles.earlier}>
          {/* Kept while it loads, so a screen reader's focus stays on it; a press meanwhile is ignored. */}
          <TextButton label="Show earlier" busy={loading} colors={colors} onPress={() => load(filter, next)} />
          {loading && <ActivityIndicator color={colors.muted} />}
        </View>
      )}
    </Group>
  );
}

/** A part of the sheet: iOS's grouped rows on a card, Android's under a heading in the primary colour. */
function Group({ title, count, colors, children }: { title: string; count?: number; colors: Colors; children: ReactNode }) {
  return (
    <View>
      <Text style={[styles.heading, IOS ? { color: colors.muted } : { color: colors.primary, fontWeight: "500" }]} accessibilityRole="header">
        {title}
        {count ? ` · ${count}` : ""}
      </Text>
      <View style={IOS ? [styles.card, { backgroundColor: colors.card }] : undefined}>{children}</View>
    </View>
  );
}

/** A label and its value; with `onPress`, a row that opens choices (›), or with `action`, one that acts. */
function Row({
  ref,
  label,
  value,
  dot,
  action = false,
  danger = false,
  busy = false,
  selectable = false,
  colors,
  onPress,
}: {
  ref?: Ref<HostInstance>;
  label: string;
  value?: string;
  /** Its value can be copied (a long press): an id. */
  selectable?: boolean;
  dot?: string | null;
  action?: boolean;
  danger?: boolean;
  /** A change is running: off (dimmed, a press ignored) but still focusable. */
  busy?: boolean;
  colors: Colors;
  onPress?: () => void;
}) {
  const content = (
    <>
      <Text style={[styles.label, { color: action ? (danger ? colors.error : colors.primary) : colors.text }, action && !danger && { textDecorationLine: colors.actionLine }, !action && value !== undefined && styles.labelBeside]}>{label}</Text>
      {value !== undefined && (
        <View style={styles.value}>
          {dot && <View style={[styles.dot, { backgroundColor: dot }]} />}
          <Text style={[styles.valueText, { color: colors.muted }]} selectable={selectable}>
            {value}
          </Text>
        </View>
      )}
      {onPress && !action && <Icon name={{ ios: "chevron.right", android: "chevron_right" }} size={14} color={colors.muted} />}
    </>
  );
  const style = [styles.row, IOS && { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }];
  return onPress ? (
    <Pressable
      ref={ref}
      // Not `disabled`, which would drop focus: a press is ignored while a change runs.
      onPress={() => !busy && onPress()}
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityState={{ disabled: busy, busy }}
      android_ripple={{ color: colors.border }}
      style={({ pressed }) => [...style, IOS && pressed && !busy && { backgroundColor: colors.secondary }, busy && { opacity: 0.6 }]}
    >
      {content}
    </Pressable>
  ) : (
    // One element for a screen reader, but not a value to copy: grouped, the reader never reaches it to copy.
    <View ref={ref} style={style} accessible={!selectable} accessibilityLabel={selectable ? undefined : value ? `${label}, ${value}` : label}>
      {content}
    </View>
  );
}

/** A list of choices in place of the details (assign, snooze, report spam), with Back; `intro` over them, `after` in a card of its own under them. */
function Choices({
  title,
  intro,
  after,
  colors,
  background,
  busy,
  failed,
  onBack,
  children,
}: {
  title: string;
  intro?: string;
  after?: ReactNode;
  colors: Colors;
  background: string;
  busy: boolean;
  failed: string | null;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <ScrollView style={{ backgroundColor: background }} contentContainerStyle={styles.sheet}>
      <View style={styles.bar}>
        <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} style={styles.back}>
          <Icon name={{ ios: "chevron.left", android: "arrow_back" }} size={IOS ? 17 : 22} color={IOS ? colors.primary : colors.text} />
          {IOS && <Text style={[styles.label, { color: colors.primary }]}>Back</Text>}
        </Pressable>
        <Text style={[styles.barTitle, { color: colors.text }]} accessibilityRole="header">
          {title}
        </Text>
        {busy && <ActivityIndicator color={colors.muted} />}
      </View>
      {failed && (
        <Text style={[styles.detail, styles.pad, { color: colors.error }]} accessibilityLiveRegion="polite">
          {failed}
        </Text>
      )}
      {intro && <Text style={[styles.detail, styles.intro, { color: colors.muted }]}>{intro}</Text>}
      <View style={IOS ? [styles.card, { backgroundColor: colors.card }] : undefined}>{children}</View>
      {after && <View style={[styles.after, IOS && [styles.card, { backgroundColor: colors.card }]]}>{after}</View>}
    </ScrollView>
  );
}

/** One to pick (its tick shows the one chosen), or with `checkbox` one to tick or untick (an empty box unticked). */
function Choice({
  label,
  detail,
  chosen = false,
  checkbox = false,
  busy,
  colors,
  onPress,
}: {
  label: string;
  detail?: string;
  chosen?: boolean;
  checkbox?: boolean;
  busy: boolean;
  colors: Colors;
  onPress: () => void;
}) {
  return (
    <Pressable
      // Not `disabled`, which would drop focus: a press is ignored while a change runs.
      onPress={() => !busy && onPress()}
      accessibilityRole={checkbox ? "checkbox" : "button"}
      accessibilityState={checkbox ? { checked: chosen, disabled: busy, busy } : { selected: chosen, disabled: busy, busy }}
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      android_ripple={{ color: colors.border }}
      style={({ pressed }) => [
        styles.row,
        IOS ? { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth } : [{ paddingRight: 16, borderRadius: 28 }, chosen && !checkbox && { backgroundColor: colors.soft }],
        IOS && pressed && !busy && { backgroundColor: colors.secondary },
        busy && { opacity: 0.6 },
      ]}
    >
      <View style={styles.choiceText}>
        <Text style={[styles.label, { color: !IOS && chosen && !checkbox ? colors.onSoft : colors.text }]}>{label}</Text>
        {detail && <Text style={[styles.meta, { color: colors.muted }]}>{detail}</Text>}
      </View>
      {checkbox ? (
        <Icon
          name={chosen ? { ios: "checkmark.circle.fill", android: "check_box" } : { ios: "circle", android: "check_box_outline_blank" }}
          size={22}
          color={chosen ? colors.primary : colors.muted}
        />
      ) : (
        chosen && <Icon name={{ ios: "checkmark", android: "check" }} size={16} color={IOS ? colors.primary : colors.onSoft} />
      )}
    </Pressable>
  );
}

function Note({ colors, children }: { colors: Colors; children: ReactNode }) {
  return <Text style={[styles.meta, { color: colors.muted }]}>{children}</Text>;
}

function Empty({ text, colors }: { text: string; colors: Colors }) {
  return <Text style={[styles.detail, styles.empty, { color: colors.muted }]}>{text}</Text>;
}

function Icon({ name, size, color }: { name: SymbolViewProps["name"]; size: number; color: string }) {
  return <SymbolView name={name} size={size} tintColor={color} />;
}

/** With `busy`: off (dimmed, a press ignored) but still focusable, as `Row` is. */
function TextButton({ label, busy = false, colors, onPress }: { label: string; busy?: boolean; colors: Colors; onPress: () => void }) {
  return (
    <Pressable onPress={() => !busy && onPress()} accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} hitSlop={8} style={busy && { opacity: 0.6 }}>
      <Text style={[styles.label, { color: colors.primary, fontWeight: "600", textDecorationLine: colors.actionLine }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hidden: { display: "none" },
  sheet: { paddingHorizontal: 16, paddingTop: IOS ? 20 : 8, paddingBottom: 40 },
  loading: { alignItems: "center", gap: 10, paddingVertical: 24 },
  who: { flexDirection: "row", alignItems: "center", gap: 12 },
  whoText: { flexShrink: 1, gap: 2 },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: 20, fontWeight: "600" },
  avatarDashed: { borderWidth: 1, borderStyle: "dashed" },
  name: { fontSize: 18, fontWeight: "600" },
  nameLine: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  nameText: { flexShrink: 1 },
  pill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  pillDot: { width: 6, height: 6, borderRadius: 3 },
  pillText: { fontSize: 12, fontWeight: "500" },
  detail: { fontSize: 14 },
  notes: { gap: 4, marginTop: 8, paddingLeft: 60 },
  groups: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 },
  group: { fontSize: 12.5, fontWeight: "500", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: "hidden" },
  heading: { fontSize: 13, marginTop: 20, marginBottom: 6, marginHorizontal: IOS ? 4 : 0 },
  card: { borderRadius: 12, paddingLeft: 14, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingVertical: 10, paddingRight: IOS ? 12 : 0 },
  label: { fontSize: 16 },
  labelBeside: { flexShrink: 1 },
  value: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 },
  valueText: { fontSize: 16, textAlign: "right", flexShrink: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  meta: { fontSize: 13, lineHeight: 18 },
  other: { gap: 2, paddingVertical: 10, paddingRight: IOS ? 12 : 0 },
  otherSubject: { fontSize: 15, fontWeight: "600" },
  empty: { paddingVertical: 12 },
  busy: { marginTop: 10 },
  pad: { paddingTop: 8, paddingHorizontal: 4 },
  bar: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, marginBottom: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 4 },
  barTitle: { fontSize: 17, fontWeight: "600", flex: 1 },
  intro: { marginBottom: 12, marginHorizontal: 4 },
  after: { marginTop: 20 },
  choiceText: { flex: 1, gap: 1, paddingLeft: IOS ? 0 : 16 },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 10, paddingRight: IOS ? 12 : 0 },
  filter: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, minHeight: 28, justifyContent: "center" },
  filterText: { fontSize: 13, fontWeight: "500" },
  activityNote: { gap: 6, paddingBottom: 8, alignItems: "flex-start" },
  event: { flexDirection: "row", gap: 10, paddingVertical: 6, paddingRight: IOS ? 12 : 0 },
  eventDot: { width: 9, height: 9, borderRadius: 5, marginTop: 4.5 },
  eventText: { flex: 1, gap: 1 },
  whoDid: { fontWeight: "600" },
  workflows: { marginTop: 4, gap: 2, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6 },
  earlier: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 },
});
