import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { openBrowserAsync } from "expo-web-browser";
import { type ComponentRef, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isLanguage, LANGUAGES } from "@tuti/shared/languages";

import {
  type Conversation,
  delivery,
  type Draft,
  draftsGeneration,
  draftWithAi,
  canEdit,
  EDIT_FIRST,
  FIRST_SENT,
  newlyKept,
  unsentKey,
  queueUnsent,
  typed,
  unsentId,
  editUnsent,
  afterFetch,
  afterSend,
  attach as attachFile,
  clearUploadFailure,
  getDraft,
  getUploadFailure,
  getUploading,
  droppedLine,
  fileSize,
  getConversation,
  isImage,
  isOnline,
  composerInset,
  isSending,
  linkParts,
  markReadIfLooking,
  type Message,
  personName,
  type Picked,
  retryTranslation,
  runsOn,
  sendUnsent,
  subscribeDraft,
  type Unsent,
  updateDraft,
  watchLive,
  withDraft,
  writer,
  writtenAt,
} from "~/lib/conversation";
import { PriorityMark } from "~/components/inbox-row";
import { getTriage, holdTriage, screenKey, showTriage, standing, subscribeTriage, type Triage, triageChanges, updateConversation } from "~/lib/details";
import { lookAt } from "~/lib/notifications";
import {
  cacheGeneration,
  conversationKey,
  forgetConversation,
  forgetProjects,
  isOffline,
  isRefused,
  isSilent,
  keep as keepCached,
  keptConversation,
  offlineNote,
  useHeldPlace,
  useMinutes,
  useStaleRetry,
  updatedNote,
} from "~/lib/offline";
import { node as probe, shows } from "~/lib/probe";
import { forgetChosen, useWide } from "~/lib/layout";
import { useClient, useSession } from "~/lib/session";
import { viaTrpc } from "~/lib/trpc";
import { type Colors, useColors } from "~/lib/theme";

type Kind = "reply" | "note";
/** Said when Edit can't, as the AI has the conversation: its composer comes with Take over. */
const TAKE_OVER_FIRST = "Take over first, then Edit.";
type Row = { message: Message; index: number } | { unsent: Unsent };

const IOS = Platform.OS === "ios";
/** Said beside Undo once a draft has taken the place of the notes it was drafted from. */
const DRAFTED = "Drafted from what you wrote";
/** How long a kept copy's links to its files surely work: the server signs them for an hour or more (its storage.ts). */
const LINKS_LAST_MS = 60 * 60_000;
/** How long "Translating…" shows after Try again, at most, as on the web (message-translation.tsx). */
const RETRY_SHOWN_MS = 45 * 60_000;

// A conversation, opened from the Inbox or a link (`tuti://conversation/12`), in the signed-in teammate's project. In a
// wide window it's shown beside the Inbox instead: whatever opened it (a row, a notification, a link, the details), and
// when the window widens with it open, it goes back to the Inbox with it chosen.
export default function ConversationRoute() {
  const { number } = useLocalSearchParams<{ number: string }>();
  const { session } = useSession();
  const wide = useWide();
  // Shown until it hands off (one opened in a wide window never is): widened under the details sheet, it stays on screen.
  const [handingOff, setHandingOff] = useState(wide);
  // Only while it's in front: with the details sheet over it, once the sheet has closed.
  useFocusEffect(
    useCallback(() => {
      if (wide) {
        setHandingOff(true);
        router.dismissTo({ pathname: "/", params: { c: number, p: session?.project } });
      }
    }, [wide, number, session?.project]),
  );
  // Opened on its own: a choice left over from a wide window is forgotten.
  useEffect(() => {
    if (!wide) {
      forgetChosen();
    }
  }, [wide]);
  // Folded back before the Inbox took it: still its own screen.
  if (handingOff && wide) {
    return null;
  }
  // One screen per conversation: its draft is read once, and goes with it.
  const key = screenKey(session!, number);
  return <ConversationScreen key={key} number={Number(number)} draftKey={key} />;
}

/** The conversation beside the Inbox's list (a wide window): its header in the pane, and `onLeave` where a screen goes back. */
export function ConversationPane({ number, onLeave }: { number: number; onLeave: () => void }) {
  const { session } = useSession();
  const key = screenKey(session!, number);
  return <ConversationScreen key={key} number={number} draftKey={key} pane onLeave={onLeave} />;
}

function ConversationScreen({ number, draftKey, pane = false, onLeave }: { number: number; draftKey: string; pane?: boolean; onLeave?: () => void }) {
  const colors = useColors();
  const client = useClient();
  const { session } = useSession();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  // As it was last kept, at once, till the server answers.
  const [kept] = useState(() => keptConversation(session!, number));
  const [conversation, setConversation] = useState<Conversation | null>(kept?.data ?? null);
  // While that's what's shown and the server hasn't answered yet: when it was kept. What only the server can say now
  // (where it stands, whether the AI has it) isn't shown, and nothing is sent.
  const [copyFrom, setCopyFrom] = useState<number | null>(kept?.at ?? null);
  const [error, setError] = useState<string | null>(null);
  // Shown as it was kept on the phone, with no connection: when it was last loaded.
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // Replies the server has, as it answered them, shown at the end till a fetch brings them: any fetch without one began
  // before it was saved, so everything in it is older.
  const [arrived, setArrived] = useState<Message[]>([]);

  // What's being written, kept on the phone as it's typed (and by sends and uploads that finish after the screen's gone).
  const draft = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeDraft(draftKey, listener), [draftKey]),
    () => getDraft(draftKey),
  );
  const setDraft = useCallback((change: (draft: Draft) => Draft, since?: number) => updateDraft(draftKey, change, since), [draftKey]);
  // An edit kept because its first version had already gone out (a 409, or a fetch), said with why on both platforms: "Not
  // sent" alone sounds like the network, and Retry would send a second reply. TalkBack's live region doesn't speak it.
  const shownUnsent = useRef(draft.unsent);
  useEffect(() => {
    if (newlyKept(shownUnsent.current, draft.unsent).length > 0) {
      AccessibilityInfo.announceForAccessibility(`Not sent: ${FIRST_SENT}`);
    }
    shownUnsent.current = draft.unsent;
  }, [draft.unsent]);
  // On screen (not under another one pushed over it): it's read only while it's looked at.
  const focused = useRef(false);
  // The newest fetch wins: an older one answering late doesn't put back what it had. Rejects when it can't (the screen's
  // own calls go through `refresh`).
  const asked = useRef(0);
  // The last fetch shown: one that waited its time out in vain says so though a newer one has started (the stream's polls
  // start one sooner than that), unless one has been shown since.
  const landed = useRef(0);
  // The message whose Try again was pressed: a screen reader's focus, on the button that's gone, goes to its "Translating…".
  const [retriedFrom, setRetriedFrom] = useState<string | null>(null);
  // Until the first fetch shown after Try again (its own or a live refresh started meanwhile): that one decides whether the
  // focus moves (not showing it queued, a network blip or a job failing fast, it doesn't, then or later), and the button
  // stays "Translating…" till then: no second Try again meanwhile.
  const focusDecidedBy = useRef<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // When what's shown last came from the server (null: it didn't): offline, it stays (what was kept may be older), said
  // to be offline since then.
  const loadedAt = useRef<number | null>(null);
  const [now] = useMinutes();
  const load = useCallback((): Promise<Conversation> => {
    const ask = ++asked.current;
    const since = draftsGeneration();
    const triageSince = triageChanges(draftKey);
    const cacheSince = cacheGeneration();
    const cacheKey = conversationKey(session!, number);
    return getConversation(client, number).then(
      (loaded) => {
        // A reply whose id a message has arrived (its answer lost): gone, from any fetch (that's never stale), but not
        // into the next teammate's drafts if they signed out meanwhile.
        afterFetch(draftKey, loaded, since);
        if (ask === asked.current) {
          landed.current = ask;
          setConversation(loaded);
          setCopyFrom(null);
          if (focusDecidedBy.current !== null) {
            const pressed = loaded.messages.find((message) => message.id === focusDecidedBy.current);
            if (!pressed || pressed.teamText != null || pressed.translationError) {
              setRetriedFrom(null);
            }
            focusDecidedBy.current = null;
            setRetrying(false);
          }
          loadedAt.current = Date.now();
          // Not over a change the details sheet made while this was on its way.
          showTriage(draftKey, loaded, triageSince);
          setError(null);
          setSavedAt(null);
          keepCached(cacheKey, loaded, cacheSince, session!.owner);
          markReadIfLooking(client, loaded, focused.current && AppState.currentState === "active");
        }
        return loaded;
      },
      (e: Error) => {
        const newest = ask === asked.current;
        if (newest && focusDecidedBy.current !== null) {
          setRetriedFrom(null);
          focusDecidedBy.current = null;
          setRetrying(false);
        }
        if (newest || (isSilent(e) && landed.current < ask)) {
          // Deleted, or its project isn't theirs any more: no copy of it stays, on the phone or the screen. Which of the
          // two the server doesn't say, so it's asked for their projects: one gone takes all that's kept of it.
          if (isRefused(e)) {
            forgetConversation(session!, number);
            viaTrpc(client.trpc.account.projects.query({}))
              .then(({ projects }) => forgetProjects(session!, (slug) => !projects.some((project) => project.slug === slug)))
              .catch(() => {});
            if (loadedAt.current === null) {
              setConversation(null);
              setCopyFrom(null);
              setSavedAt(null);
            }
          }
          // No connection: what's shown stays, or it's as it was last kept, if it was, saying so.
          const saved = isOffline(e) ? keptConversation(session!, number) : null;
          if (isOffline(e) && loadedAt.current !== null) {
            setSavedAt(loadedAt.current);
            setError(null);
          } else if (saved) {
            setConversation(saved.data);
            setCopyFrom(null);
            // Never Hand back from a copy kept offline: whether it's offered is the server's to say now.
            showTriage(draftKey, { ...saved.data, handBack: undefined }, triageSince);
            setSavedAt(saved.at);
            setError(null);
          } else {
            setError(e.message);
          }
        }
        throw e;
      },
    );
  }, [client, number, draftKey, session]);
  const refresh = useCallback(() => void load().catch(() => {}), [load]);
  // VoiceOver has no live regions: a failed fetch is announced (TalkBack reads the live region), and so is showing what
  // was kept.
  useEffect(() => {
    if (error && IOS) {
      AccessibilityInfo.announceForAccessibility(error);
    }
  }, [error]);
  useEffect(() => {
    if (savedAt !== null && IOS) {
      AccessibilityInfo.announceForAccessibility(offlineNote(savedAt));
    }
  }, [savedAt]);

  // Live while it's on screen and the app is in front: the stream says when it changed (and opening it fetches it).
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!active || !session) {
      return;
    }
    return watchLive(session, (changed) => {
      if (changed === null || changed === number) {
        refresh();
      }
    });
  }, [active, session, number, refresh]);
  // Said to be offline, or a copy whose first fetch failed: sending waits for one that doesn't.
  useStaleRetry((savedAt !== null || (copyFrom !== null && error !== null)) && active, refresh);
  const heldPlace = useHeldPlace(copyFrom !== null);
  // Fetched as it comes on screen, the first time and when a screen over it closes (the stream may have said nothing
  // since): what's unread then is read, as it's looked at.
  const project = session?.project;
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      refresh();
      // Its notifications don't show over it.
      const away = project ? lookAt({ project, number }) : () => {};
      return () => {
        focused.current = false;
        away();
      };
    }, [refresh, project, number]),
  );
  // The keyboard covers the home indicator: no space kept for it under the composer then.
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const shown = Keyboard.addListener(IOS ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboard(true));
    const hidden = Keyboard.addListener(IOS ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboard(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  // Its status and assignee, as the details sheet over it changes them too.
  const triage = useSyncExternalStore(subscribeTriage, () => getTriage(draftKey));
  useEffect(() => holdTriage(draftKey), [draftKey]);
  const details = () => router.push(`/conversation/${number}/details`);

  const [kind, setKind] = useState<Kind>("reply");
  // Files uploading, also those started before the screen was opened again.
  const uploading = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeDraft(draftKey, listener), [draftKey]),
    () => getUploading(draftKey),
  );
  const [drafting, setDrafting] = useState(false);
  // A draft that took the place of the team's notes, and the notes, to bring back while the reply is still the draft.
  const [replaced, setReplaced] = useState<{ notes: string; draft: string } | null>(null);
  // Draft with AI's answer, or what a send's answer says (kept open).
  const [aiNotice, setNotice] = useState<string | null>(null);
  // Why the latest upload failed, whichever screen picked the file: said here till the next pick or a send.
  const uploadFailure = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeDraft(draftKey, listener), [draftKey]),
    () => getUploadFailure(draftKey),
  );
  useEffect(() => {
    if (replaced && IOS) {
      AccessibilityInfo.announceForAccessibility(DRAFTED);
    }
  }, [replaced]);
  // Both said, each on its line: neither hides the other.
  const notice = [uploadFailure, aiNotice].filter(Boolean).join("\n") || null;
  useEffect(() => {
    if (notice && IOS) {
      AccessibilityInfo.announceForAccessibility(notice);
    }
  }, [notice]);

  // The AI has it: "The AI has this conversation. Take over" in place of the composer, so taking over comes before typing (a
  // teammate's reply would take it over too, and the AI could answer mid-draft). Closed too: it's still the AI's.
  const withAi = !!conversation && triage?.handledBy === "ai";
  // Undo while the reply, on screen, is still the draft that replaced the notes.
  const canUndo = !!replaced && kind === "reply" && !withAi && draft.reply === replaced.draft;
  const [taking, setTaking] = useState(false);
  // Taken over here: a screen reader's focus, on the button that's gone, goes to the reply field that took its place,
  // whichever answer brings it back (the change's, or a fetch the stream asked for that beat it).
  const replyField = useRef<ComponentRef<typeof TextInput>>(null);
  const tookOver = useRef(false);
  useEffect(() => {
    if (!withAi && tookOver.current) {
      tookOver.current = false;
      if (replyField.current) {
        AccessibilityInfo.sendAccessibilityEvent(replyField.current, "focus");
      }
    }
  }, [withAi]);
  const takeOver = async () => {
    if (taking) {
      return;
    }
    setTaking(true);
    setNotice(null);
    tookOver.current = true;
    try {
      showTriage(draftKey, await updateConversation(client, number, { handledBy: "team" }));
      AccessibilityInfo.announceForAccessibility("Taken over");
      // What's kept of it for reading offline says so too.
      refresh();
    } catch (e) {
      tookOver.current = false;
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setTaking(false);
    }
  };

  // Try again's messages (every one whose translation had failed), with their language then: "Translating…" on them
  // until the live refresh brings the result, or one known since settles it, as on the web.
  const [retried, setRetried] = useState<ReadonlyMap<string, string | null>>(new Map());
  useEffect(() => {
    if (retried.size === 0) {
      return;
    }
    const timer = setTimeout(() => setRetried(new Map()), RETRY_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [retried]);
  const retry = async (from: string) => {
    if (retrying || !conversation) {
      return;
    }
    const failed = conversation.messages.filter((message) => message.author === "user" && message.teamText == null && message.translationError);
    setRetrying(true);
    setNotice(null);
    const why = await retryTranslation(client, number);
    if (why) {
      setNotice(why);
      setRetrying(false);
    } else {
      setRetried(new Map(failed.map((message) => [message.id, message.language])));
      setRetriedFrom(from);
      focusDecidedBy.current = from;
      // VoiceOver has no live regions: the line that took Try again's place is said.
      if (IOS) {
        AccessibilityInfo.announceForAccessibility("Translating…");
      }
      // The first fetch shown from here (this one, or a live refresh started meanwhile) ends `retrying` (in `load`).
      await load().catch(() => {});
    }
  };
  const translating = (message: Message) => retried.has(message.id) && !(retried.get(message.id) === null && message.language !== null);

  const deliver = async (unsent: Unsent) => {
    const sent = await sendUnsent(client, draftKey, number, unsent, load, (message) =>
      setArrived((now) => [...now, message].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))),
    );
    if (!sent) {
      // An edit kept as its first version had gone out is said by the effect below, with why; a reply that went but
      // wasn't closed says so (its error), never "Not sent".
      const left = getDraft(draftKey).unsent.find((one) => unsentKey(one) === unsentKey(unsent));
      if (IOS && left?.error !== FIRST_SENT) {
        AccessibilityInfo.announceForAccessibility(left?.closeOnly && left.error ? left.error : "Not sent");
      }
    } else {
      const { leave, notice } = afterSend(sent, focused.current);
      if (leave && pane) {
        // Answered and closed: done with, the pane emptied.
        onLeave?.();
      } else if (leave && router.canGoBack()) {
        // Answered and closed: done with, back to the Inbox.
        router.back();
      } else if (notice) {
        // Not closed after all: said here (and announced), as the web does.
        setNotice(notice);
      }
    }
  };

  const text = draft[kind];
  // Not before it's loaded: a reply says what it answers (`seen`), which closing it depends on. Nor from a copy till the
  // server has answered: the AI may have it by now.
  const canSend = !!conversation && copyFrom === null && !!text.trim() && uploading.length === 0;
  const send = (close = false) => {
    if (!canSend) {
      return;
    }
    // Sent: its Undo is done with (an Edit bringing the same text back mustn't offer the notes again).
    setReplaced(null);
    const unsent: Unsent = {
      id: unsentId(draft, kind),
      body: text.trim(),
      note: kind === "note",
      close: close && kind === "reply",
      files: draft.files,
      seen: conversation!.messages.at(-1)?.createdAt ?? null,
    };
    setNotice(null);
    clearUploadFailure(draftKey);
    setDraft((now) => queueUnsent(now, kind, unsent));
    void deliver(unsent);
  };
  const discard = (unsent: Unsent) => setDraft((now) => ({ ...now, unsent: now.unsent.filter((one) => one.id !== unsent.id) }));
  // Back into the composer, with its files, to change what the server refused (too many files, one gone).
  const edit = (unsent: Unsent) => {
    // No composer to put it in while the AI has it.
    if (withAi || !canEdit(draft, unsent, uploading.length)) {
      setNotice(withAi ? TAKE_OVER_FIRST : EDIT_FIRST);
      return;
    }
    setDraft((now) => editUnsent(now, unsent));
    setKind(unsent.note ? "note" : "reply");
  };

  const attachPicked = (picked: Picked | null) => {
    if (!picked) {
      return;
    }
    setNotice(null);
    void attachFile(client, draftKey, picked);
  };
  const pickPhoto = async () => {
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      // JPEG rather than HEIC: what every browser shows.
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    const asset = picked.assets?.[0];
    attachPicked(
      asset
        ? { uri: asset.uri, name: asset.fileName ?? asset.uri.split("/").pop() ?? "photo.jpg", contentType: asset.mimeType ?? "image/jpeg", size: asset.fileSize ?? 0 }
        : null,
    );
  };
  const pickFile = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    const asset = picked.assets?.[0];
    attachPicked(asset ? { uri: asset.uri, name: asset.name, contentType: asset.mimeType ?? "application/octet-stream", size: asset.size ?? 0 } : null);
  };

  const suggest = async () => {
    if (drafting) {
      return;
    }
    setDrafting(true);
    setNotice(null);
    setReplaced(null);
    const since = draftsGeneration();
    // What's written in the reply is the team's notes on what it should say (from the Reply tab, where they see it).
    const notes = kind === "reply" && draft.reply.trim() ? draft.reply : undefined;
    const result = await draftWithAi(client, number, notes);
    setDrafting(false);
    if ("draft" in result) {
      // Undo only where it took the notes' place: not below what was typed meanwhile, nor into a box sent or cleared
      // meanwhile (the notes gone already), nor when the update is dropped as the drafts moved on (the updater doesn't run).
      let took = false;
      setDraft((now) => {
        took = !!notes && now.reply === notes;
        return { ...now, reply: withDraft(now.reply, result.draft, notes) };
      }, since);
      if (notes && took) {
        setReplaced({ notes, draft: result.draft });
      }
      setKind("reply");
    } else {
      setNotice(result.notice);
    }
  };

  const person = conversation ? personName(conversation.user) : "";
  const messages = conversation ? [...conversation.messages, ...arrived.filter((message) => !conversation.messages.some((one) => one.id === message.id))] : [];
  // One that has arrived is in the draft till its send's own fetch is in: its message is shown, never its bubble too.
  const waiting = draft.unsent.filter((unsent) => !arrived.some((message) => message.requestId === unsent.id));
  const rows: Row[] = conversation ? [...waiting.map((unsent) => ({ unsent })).reverse(), ...messages.map((message, index) => ({ message, index })).reverse()] : [];

  useEffect(() => shows("conversation", { rows: conversation?.messages.length ?? 0, total: rows.length, sending: rows.filter((r) => "unsent" in r).length, last: conversation?.messages.at(-1)?.body.slice(0, 20), note: savedAt !== null, copy: copyFrom !== null, triage: triage?.status, canSend, error }));
  return (
    // In the pane on iOS the Inbox's padding already puts it under the header: counted again, the composer floats above the keyboard.
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.card }}
      behavior="padding"
      keyboardVerticalOffset={pane && IOS ? 0 : headerHeight}
    >
      {pane ? (
        // Beside the list: its header in the pane, the Inbox's own header above both.
        <View style={[styles.paneHeader, { borderBottomColor: colors.border }]}>
          {conversation && <Person conversation={conversation} colors={colors} onPress={details} />}
          {triage && conversation && <Standing triage={triage} colors={colors} onPress={details} />}
        </View>
      ) : (
        <Stack.Screen
          options={{
            title: person,
            headerLargeTitleEnabled: false,
            headerStyle: { backgroundColor: colors.card },
            headerShadowVisible: true,
            headerTitle: conversation ? () => <Person conversation={conversation} colors={colors} onPress={details} /> : "",
            // Once this screen's fetch has answered: what's kept from an earlier visit may be out of date.
            headerRight: triage && conversation ? () => <Standing triage={triage} colors={colors} onPress={details} /> : undefined,
          }}
        />
      )}
      {!conversation ? (
        <View style={styles.center}>
          <Text style={[styles.body, { color: error ? colors.error : colors.muted, textAlign: "center" }]} accessibilityLiveRegion="polite">
            {error ?? "Loading…"}
          </Text>
          {error && <TextButton colors={colors} label="Try again" onPress={refresh} />}
        </View>
      ) : (
        <FlatList
          testID="messages"
          inverted
          data={rows}
          // An unsent reply by its first id: given a new one (an edit kept), it's the same bubble, and keeps a reader's place.
          keyExtractor={(row) => ("unsent" in row ? unsentKey(row.unsent) : row.message.id)}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.messages}
          {...heldPlace}
          // Inverted: the footer is the top, the header the bottom.
          ListFooterComponent={
            <View style={styles.subject}>
              <Text style={[styles.subjectText, { color: colors.text }]} accessibilityRole="header">
                {conversation.subject}
              </Text>
              <View style={styles.numbered}>
                <Text style={[styles.meta, { color: colors.muted }]}>#{conversation.number}</Text>
                {triage?.priority && <PriorityMark colors={colors} />}
              </View>
            </View>
          }
          ListHeaderComponent={
            error ? (
              <View style={styles.failed}>
                <Text style={[styles.meta, styles.stale, { color: colors.error }]} accessibilityLiveRegion="polite">
                  {error}
                </Text>
                {copyFrom !== null && (
                  <>
                    <Text style={[styles.meta, { color: colors.muted }]}>{updatedNote(copyFrom, now)}</Text>
                    <TextButton colors={colors} label="Try again" onPress={refresh} />
                  </>
                )}
              </View>
            ) : savedAt !== null ? (
              // Kept from when it was last loaded: said quietly, with when.
              <Text style={[styles.meta, styles.stale, { color: colors.muted }]} accessibilityLiveRegion="polite">
                {offlineNote(savedAt, now)}
              </Text>
            ) : undefined
          }
          renderItem={({ item }) =>
            "unsent" in item ? (
              <UnsentBubble
                unsent={item.unsent}
                sending={isSending(item.unsent.id)}
                held={copyFrom !== null}
                colors={colors}
                onRetry={() => void deliver(item.unsent)}
                onEdit={() => edit(item.unsent)}
                onDiscard={() => discard(item.unsent)}
              />
            ) : (
              <Bubble
                message={item.message}
                person={person}
                runs={runsOn(messages, item.index, person)}
                colors={colors}
                translating={translating(item.message)}
                linksDead={copyFrom !== null && now - copyFrom > LINKS_LAST_MS}
                // An older server doesn't say: no Try again.
                onRetry={conversation.canRetryTranslation === true ? () => void retry(item.message.id) : undefined}
                retrying={retrying}
                retriedHere={retriedFrom === item.message.id}
                // Once: not again when a teammate's Try again, or the list redrawing it, brings the line back.
                onFocusedTranslating={() => setRetriedFrom(null)}
              />
            )
          }
        />
      )}

      <View style={{ paddingBottom: composerInset(insets.bottom, keyboard) + 8 }}>
      {withAi ? (
        <View style={[IOS ? styles.composerIos : styles.composerAndroid, styles.takeOver, IOS ? { borderColor: colors.border, backgroundColor: colors.card } : { backgroundColor: colors.secondary }]}>
          <Text style={[styles.body, styles.answering, { color: colors.muted }]}>The AI has this conversation.</Text>
          <Pressable
            // Not `disabled`, which would drop focus while it's asked: a press is ignored then.
            onPress={() => void takeOver()}
            accessibilityRole="button"
            accessibilityState={{ busy: taking }}
            style={({ pressed }) => [styles.takeOverButton, { backgroundColor: colors.primary, opacity: pressed || taking ? 0.6 : 1 }]}
          >
            <Text style={[styles.takeOverText, { color: colors.onPrimary }]}>Take over</Text>
          </Pressable>
        </View>
      ) : (
      <View style={[IOS ? styles.composerIos : styles.composerAndroid, IOS ? { borderColor: colors.border, backgroundColor: kind === "note" ? colors.note : colors.card } : { backgroundColor: kind === "note" ? colors.note : colors.secondary }]}>
        <View style={[styles.tabs, { borderBottomColor: colors.border }]} accessibilityRole="tablist">
          {(["reply", "note"] as const).map((tab) => (
            <Pressable
              key={tab}
              onPress={() => setKind(tab)}
              accessibilityRole="tab"
              accessibilityState={{ selected: kind === tab }}
              hitSlop={6}
              style={[styles.tab, kind === tab && { borderBottomColor: tab === "note" ? colors.onNote : colors.primary }]}
            >
              <Text style={[styles.tabText, { color: kind === tab ? colors.text : colors.muted }]}>{tab === "reply" ? "Reply" : "Note"}</Text>
            </Pressable>
          ))}
        </View>
        {(draft.files.length > 0 || uploading.length > 0) && (
          <View style={styles.files}>
            {draft.files.map((file) => (
              <View key={file.id} style={[styles.chip, { backgroundColor: colors.page, borderColor: colors.border }]}>
                <Text style={[styles.meta, { color: colors.text, flexShrink: 1 }]} numberOfLines={1}>
                  {file.name}
                </Text>
                <Pressable
                  onPress={() => setDraft((now) => ({ ...now, files: now.files.filter((one) => one.id !== file.id) }))}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${file.name}`}
                  hitSlop={10}
                >
                  <Icon name={{ ios: "xmark", android: "close" }} size={14} color={colors.muted} />
                </Pressable>
              </View>
            ))}
            {uploading.map(({ id, name }) => (
              <View key={id} style={[styles.chip, { backgroundColor: colors.page, borderColor: colors.border }]}>
                <ActivityIndicator size="small" color={colors.muted} />
                <Text style={[styles.meta, { color: colors.muted, flexShrink: 1 }]} numberOfLines={1}>
                  {name}
                </Text>
              </View>
            ))}
          </View>
        )}
        <TextInput
          ref={replyField}
          value={text}
          onChangeText={(text) => setDraft((now) => typed(now, kind, text))}
          placeholder={kind === "note" ? "Write a note only your team sees…" : "Write a reply, or notes for Draft with AI…"}
          placeholderTextColor={colors.muted}
          accessibilityLabel={kind === "note" ? "Note" : "Reply"}
          multiline
          style={[styles.input, { color: colors.text }]}
        />
        <View style={styles.tools}>
          <IconButton
            label="Attach a photo or file"
            icon={{ ios: "paperclip", android: "attach_file" }}
            colors={colors}
            onPress={() =>
              menu(
                [
                  { label: "Photo", onPress: () => void pickPhoto() },
                  { label: "File", onPress: () => void pickFile() },
                ],
                "Attach",
              )
            }
          />
          <Pressable
            onPress={() => void suggest()}
            accessibilityRole="button"
            accessibilityHint={kind === "reply" && draft.reply.trim() && !drafting ? "From what you wrote, which it replaces" : undefined}
            accessibilityState={{ busy: drafting }}
            style={({ pressed }) => [styles.draft, { backgroundColor: colors.soft, opacity: pressed || drafting ? 0.6 : 1 }]}
          >
            {drafting ? <ActivityIndicator size="small" color={colors.onSoft} /> : <Icon name={{ ios: "sparkles", android: "auto_awesome" }} size={14} color={colors.onSoft} />}
            <Text style={[styles.draftText, { color: colors.onSoft }]}>{drafting ? "Drafting…" : "Draft with AI"}</Text>
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable
            onPress={() => send()}
            // Holding Send offers Send and close (a reply only).
            onLongPress={kind === "reply" && canSend ? () => menu([{ label: "Send and close", onPress: () => send(true) }]) : undefined}
            accessibilityRole="button"
            accessibilityLabel={kind === "note" ? "Add note" : "Send"}
            accessibilityState={{ disabled: !canSend }}
            accessibilityActions={kind === "reply" ? [{ name: "longpress", label: "Send and close" }] : undefined}
            onAccessibilityAction={(event) => event.nativeEvent.actionName === "longpress" && send(true)}
            // Off (nothing to send), a faded neutral circle: the main colour at part strength still reads as a button to press.
            style={({ pressed }) => [styles.send, canSend ? { backgroundColor: colors.primary, opacity: pressed ? 0.7 : 1 } : { backgroundColor: colors.input, opacity: 0.6 }]}
          >
            <Icon name={{ ios: "arrow.up", android: "send" }} size={18} color={canSend ? colors.onPrimary : colors.muted} />
          </Pressable>
        </View>
      </View>
      )}
      {notice && (
        <Text style={[styles.meta, styles.notice, { color: colors.muted }]} accessibilityLiveRegion="polite">
          {notice}
        </Text>
      )}
      {/* No ⌘Z on a phone: the notes it replaced come back from here, while the reply is still the draft. */}
      {canUndo && (
        <View style={[styles.notice, styles.replaced]}>
          <Text style={[styles.meta, { color: colors.muted }]} accessibilityLiveRegion="polite">
            {DRAFTED}
          </Text>
          <Pressable
            onPress={() => {
              setDraft((now) => ({ ...now, reply: now.reply === replaced.draft ? replaced.notes : now.reply }));
              // Undo goes with this press: a screen reader's focus moves to the reply, which has the notes back.
              if (replyField.current) {
                AccessibilityInfo.sendAccessibilityEvent(replyField.current, "focus");
              }
              setReplaced(null);
            }}
            accessibilityRole="button"
            hitSlop={12}
          >
            <Text style={[styles.meta, { color: colors.primary, fontWeight: "600", textDecorationLine: colors.actionLine }]}>Undo</Text>
          </Pressable>
        </View>
      )}
      </View>
    </KeyboardAvoidingView>
  );
}

/** Who it's with, in the header: their initial, name, and Online and their company under it. Opens the details. */
function Person({ conversation, colors, onPress }: { conversation: Conversation; colors: Colors; onPress: () => void }) {
  const name = personName(conversation.user);
  const online = isOnline(conversation.onlineUntil);
  const about = [online && "Online", conversation.company].filter(Boolean).join(" · ");
  return (
    <Pressable
      onPress={onPress}
      style={styles.person}
      accessible
      accessibilityRole="header"
      accessibilityLabel={[name, about].filter(Boolean).join(", ")}
      accessibilityHint="Shows who they are"
    >
      <View style={[styles.avatar, { backgroundColor: colors.soft }]}>
        <Text style={[styles.avatarText, { color: colors.onSoft }]}>{name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <View style={{ flexShrink: 1 }}>
        <Text style={[styles.personName, { color: colors.text }]} numberOfLines={1}>
          {name}
        </Text>
        {about ? (
          <View style={styles.about}>
            {online && <View style={[styles.dot, { backgroundColor: colors.online }]} />}
            <Text style={[styles.meta, { color: colors.muted }]} numberOfLines={1}>
              {about}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Where it stands and who has it, in the header (the status a Send and close or a kept-open reply changes). Opens the details. */
function Standing({ triage, colors, onPress }: { triage: Triage; colors: Colors; onPress: () => void }) {
  const word = standing(triage);
  const assignee = triage.assignee?.name;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${word}, ${assignee ? `assigned to ${assignee}` : "unassigned"}, details`}
      hitSlop={6}
      style={({ pressed }) => [styles.standing, { opacity: pressed ? 0.6 : 1 }]}
    >
      <View style={[styles.dot, { backgroundColor: word === "Open" ? colors.onNote : colors.muted }]} />
      <Text style={[styles.standingText, { color: colors.text }]}>{word}</Text>
      {assignee ? (
        <View style={[styles.face, { backgroundColor: colors.soft }]}>
          <Text style={[styles.faceText, { color: colors.onSoft }]}>{assignee.slice(0, 1).toUpperCase()}</Text>
        </View>
      ) : (
        <Icon name={{ ios: "person.badge.plus", android: "person_add" }} size={18} color={colors.muted} />
      )}
    </Pressable>
  );
}

/** A message as the web's Inbox shows it: the user's on the left, the team's on the right in green, notes in the note colour. */
function Bubble({
  message,
  person,
  runs,
  colors,
  translating,
  linksDead,
  onRetry,
  retrying,
  retriedHere,
  onFocusedTranslating,
}: {
  message: Message;
  person: string;
  runs: boolean;
  colors: Colors;
  /** Queued again by Try again: "Translating…" until the result is in. */
  translating: boolean;
  /** Its files' links may not work any more (a copy's, till the server answers): no picture is asked for, nor a file opened. */
  linksDead: boolean;
  /** Try again on a failed translation; none where it can't run. */
  onRetry?: () => void;
  retrying: boolean;
  /** Its own Try again was pressed: its "Translating…" takes the screen reader's focus. */
  retriedHere: boolean;
  onFocusedTranslating: () => void;
}) {
  const fromTeam = message.author !== "user";
  const who = writer(message, person);
  const sent = delivery(message);
  const tone = message.note ? colors.text : fromTeam ? colors.onPrimary : colors.text;
  // The line under a translated message: muted, and on the team's green bubble in its text colour, as on the web.
  const line = fromTeam ? colors.onPrimary : colors.muted;
  // The other side of a translated message: the original, or for a reply the translation the customer got.
  const [other, setOther] = useState(false);
  // `!= null`: an older server, or a conversation kept from before, has no teamText at all.
  const translated = message.teamText != null;
  const failed = !fromTeam && !translated && message.translationError;
  const name = message.language && nativeLanguageName(message.language);
  const translatingShown = !fromTeam && !translated && !failed && translating;
  const translatingLine = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    if (translatingShown && retriedHere && translatingLine.current) {
      AccessibilityInfo.sendAccessibilityEvent(translatingLine.current, "focus");
      onFocusedTranslating();
    }
  }, [translatingShown, retriedHere, onFocusedTranslating]);
  return (
    <View ref={(n) => { probe("msg", message.id.slice(0, 6), n); }} style={[styles.message, { alignItems: fromTeam ? "flex-end" : "flex-start" }, runs && styles.run]}>
      <View
        style={[
          styles.bubble,
          message.note
            ? { backgroundColor: colors.note, borderColor: colors.onNote, borderWidth: StyleSheet.hairlineWidth, borderStyle: "dashed", borderRadius: 12 }
            : { backgroundColor: fromTeam ? colors.primary : colors.customer },
        ]}
      >
        {message.note && (
          <View style={styles.noteBy}>
            <Icon name={{ ios: "lock.fill", android: "lock" }} size={11} color={colors.onNote} />
            <Text style={[styles.noteByText, { color: colors.onNote }]}>Internal note · {who}</Text>
          </View>
        )}
        {/* `body` is in `language` (the customer's) where it's what's shown: VoiceOver reads it in that voice. */}
        <Body text={translated && !other ? message.teamText! : message.body} color={tone} language={translated && !other ? undefined : (message.language ?? undefined)} />
        {translated && (
          // The toggle its own control, not a span in the line: screen readers and keyboards reach it.
          <View style={[styles.translation, styles.translationRow]}>
            <Text style={[styles.meta, { color: line }]}>{fromTeam ? (name ? `Sent in ${name}` : "Sent translated") : name ? `Translated from ${name}` : "Translated"} ·</Text>
            <Pressable onPress={() => setOther(!other)} accessibilityRole="button" hitSlop={8}>
              <Text style={[styles.meta, styles.toggle, { color: line }]}>
                {/* The AI's reply (or a workflow's set reply): no "yours" to show, as on the web. */}
                {message.author === "ai"
                  ? other
                    ? "Show in your language"
                    : "Show as sent"
                  : other
                    ? fromTeam
                      ? "Show yours"
                      : "Show translation"
                    : fromTeam
                      ? "Show translation"
                      : "Show original"}
              </Text>
            </Pressable>
          </View>
        )}
        {failed ? (
          <View style={[styles.translation, styles.translationRow]}>
            <Text style={[styles.meta, { color: line }]}>
              {/* Some reasons say it already ("Couldn't queue its translation"). */}
              {failed.startsWith("Couldn't") ? failed : `Couldn't translate it: ${failed}`}
              {onRetry && " ·"}
            </Text>
            {onRetry && (
              // Not `disabled`, which would drop focus while it's asked: a press is ignored then.
              <Pressable onPress={onRetry} accessibilityRole="button" accessibilityState={{ busy: retrying }} hitSlop={8}>
                <Text style={[styles.meta, styles.toggle, { color: line }]}>{retrying ? "Translating…" : "Try again"}</Text>
              </Pressable>
            )}
          </View>
        ) : (
          translatingShown && (
            <Text ref={translatingLine} style={[styles.meta, styles.translation, { color: line }]} accessibilityLiveRegion="polite">
              Translating…
            </Text>
          )
        )}
        <Attachments message={message} colors={colors} tone={tone} linksDead={linksDead} />
      </View>
      {!runs && (
        <Text style={[styles.meta, styles.by, { color: colors.muted, textAlign: fromTeam ? "right" : "left" }]}>
          {message.note ? "" : `${who} · `}
          {writtenAt(message.createdAt)}
          {sent && <Text style={sent.problem ? { color: colors.error } : undefined}> · {sent.text}</Text>}
        </Text>
      )}
    </View>
  );
}

/** A reply or note that hasn't arrived yet: sending, or kept with Retry (`held`: not till the server has answered). */
function UnsentBubble({ unsent, sending, held, colors, onRetry, onEdit, onDiscard }: { unsent: Unsent; sending: boolean; held: boolean; colors: Colors; onRetry: () => void; onEdit: () => void; onDiscard: () => void }) {
  return (
    <View style={[styles.message, { alignItems: "flex-end" }]}>
      <View
        style={[
          styles.bubble,
          unsent.note ? { backgroundColor: colors.note, borderRadius: 12 } : { backgroundColor: colors.primary },
          { opacity: sending ? 0.6 : 1 },
          !sending && { borderWidth: 1.5, borderColor: colors.error },
        ]}
      >
        <Body text={unsent.body} color={unsent.note ? colors.text : colors.onPrimary} />
        {unsent.files.map((file) => (
          <Text key={file.id} style={[styles.meta, { color: unsent.note ? colors.muted : colors.onPrimary }]} numberOfLines={1}>
            {file.name} · {fileSize(file.size)}
          </Text>
        ))}
      </View>
      {/* The buttons stay while it sends, off, so a keyboard or screen reader keeps its place on Retry. */}
      {/* An edit kept as its first version had gone out is announced, on both platforms: not read twice here. */}
      <View style={styles.unsentStatus} accessibilityLiveRegion={unsent.error === FIRST_SENT ? "none" : "polite"}>
        <Text style={[styles.meta, { color: sending ? colors.muted : colors.error, textAlign: "right" }]}>
          {/* A Send and close that went out but didn't close says so as it is, not as "Not sent". */}
          {sending ? "Sending…" : unsent.closeOnly ? unsent.error : unsent.error ? `Not sent: ${unsent.error}` : "Not sent"}
        </Text>
        <View style={styles.unsentActions}>
          <TextButton colors={colors} label="Retry" onPress={onRetry} disabled={sending || held} />
          <TextButton colors={colors} label="Edit" onPress={onEdit} disabled={sending} />
          <TextButton colors={colors} label="Delete" onPress={onDiscard} disabled={sending} muted />
        </View>
      </View>
    </View>
  );
}

/**
 * A language's name in itself ("Español" for es): the portal's languages by their list, as Hermes on Android lacks
 * Intl.DisplayNames; others by Intl where the phone has it, else by their base language's ("Español" for es-419); null
 * where neither can say.
 */
function nativeLanguageName(code: string): string | null {
  if (isLanguage(code)) {
    return LANGUAGES[code].native;
  }
  try {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    if (name) {
      return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
    }
  } catch {}
  const base = code.split("-")[0]!;
  return isLanguage(base) ? LANGUAGES[base].native : null;
}

/** Plain text, its web addresses tappable. */
function Body({ text, color, language }: { text: string; color: string; language?: string }) {
  return (
    <Text style={[styles.body, { color }]} selectable accessibilityLanguage={language}>
      {linkParts(text).map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} style={styles.link} onPress={() => void Linking.openURL(part)} accessibilityRole="link">
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

/** Images shown, other files as rows that open them (their links are signed: no session needed). */
function Attachments({ message, colors, tone, linksDead }: { message: Message; colors: Colors; tone: string; linksDead: boolean }) {
  if (message.attachments.length === 0 && message.attachmentsDropped === 0) {
    return null;
  }
  return (
    <View style={styles.attachments}>
      {message.attachments.map((attachment) =>
        isImage(attachment) ? (
          <Pressable key={attachment.id} onPress={() => void openBrowserAsync(attachment.url!)} disabled={linksDead} accessibilityRole="imagebutton" accessibilityLabel={attachment.filename}>
            <Picture uri={linksDead ? undefined : attachment.url!} colors={colors} />
          </Pressable>
        ) : (
          <Pressable
            key={attachment.id}
            onPress={() => attachment.url && void openBrowserAsync(attachment.url)}
            disabled={!attachment.url || linksDead}
            accessibilityRole="button"
            accessibilityLabel={`${attachment.filename}, ${fileSize(attachment.size)}`}
            style={({ pressed }) => [styles.file, { backgroundColor: colors.card, opacity: pressed ? 0.7 : 1 }]}
          >
            <Icon name={{ ios: "doc", android: "description" }} size={18} color={colors.muted} />
            <View style={{ flexShrink: 1 }}>
              <Text style={[styles.fileName, { color: colors.text }]} numberOfLines={1}>
                {attachment.filename}
              </Text>
              <Text style={[styles.meta, { color: colors.muted }]}>{fileSize(attachment.size)}</Text>
            </View>
          </Pressable>
        ),
      )}
      {message.attachmentsDropped > 0 && <Text style={[styles.meta, { color: tone }]}>{droppedLine(message.attachmentsDropped)}</Text>}
    </View>
  );
}

/** An image at its own shape, at most 220 by 280; an empty box without its `uri`. */
function Picture({ uri, colors }: { uri: string | undefined; colors: Colors }) {
  const [ratio, setRatio] = useState(4 / 3);
  return (
    <Image
      source={{ uri }}
      onLoad={({ nativeEvent: { source } }) => source.width && source.height && setRatio(Math.max(source.width / source.height, 220 / 280))}
      style={[styles.image, { aspectRatio: ratio, backgroundColor: colors.secondary }]}
      resizeMode="cover"
    />
  );
}

function Icon({ name, size, color }: { name: SymbolViewProps["name"]; size: number; color: string }) {
  return <SymbolView name={name} size={size} tintColor={color} />;
}

function IconButton({ label, icon, colors, onPress }: { label: string; icon: SymbolViewProps["name"]; colors: Colors; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={6} style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}>
      <Icon name={icon} size={20} color={colors.muted} />
    </Pressable>
  );
}

function TextButton({ colors, label, onPress, muted, disabled = false }: { colors: Colors; label: string; onPress: () => void; muted?: boolean; disabled?: boolean }) {
  return (
    // Not `disabled`, which would drop focus: a press is ignored while it's off.
    <Pressable
      onPress={() => !disabled && onPress()}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      hitSlop={8}
      style={({ pressed }) => ({ opacity: disabled ? 0.4 : pressed ? 0.6 : 1 })}
    >
      <Text style={[styles.textButton, muted ? { color: colors.muted } : { color: colors.primary, textDecorationLine: colors.actionLine }]}>{label}</Text>
    </Pressable>
  );
}

/** A short list of choices, as the platform offers one: an action sheet on iOS, a dialog on Android. */
function menu(choices: { label: string; onPress: () => void }[], title?: string) {
  if (IOS) {
    ActionSheetIOS.showActionSheetWithOptions({ title, options: [...choices.map((choice) => choice.label), "Cancel"], cancelButtonIndex: choices.length }, (index) =>
      choices[index]?.onPress(),
    );
  } else {
    Alert.alert(title ?? "", undefined, [{ text: "Cancel", style: "cancel" }, ...choices.map((choice) => ({ text: choice.label, onPress: choice.onPress }))], { cancelable: true });
  }
}

const styles = StyleSheet.create({
  paneHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  messages: { paddingHorizontal: 12, paddingVertical: 8 },
  subject: { paddingVertical: 12, gap: 2 },
  subjectText: { fontSize: 17, fontWeight: "600" },
  numbered: { flexDirection: "row", alignItems: "center", gap: 8 },
  stale: { paddingVertical: 6, textAlign: "center" },
  failed: { alignItems: "center", gap: 6 },
  message: { marginBottom: 10 },
  run: { marginBottom: 3 },
  bubble: { maxWidth: "82%", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, gap: 6 },
  body: { fontSize: 16, lineHeight: 21 },
  link: { textDecorationLine: "underline" },
  meta: { fontSize: 12.5, lineHeight: 17 },
  translation: { marginTop: 4 },
  translationRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  toggle: { fontWeight: "600", textDecorationLine: "underline" },
  by: { marginTop: 3, paddingHorizontal: 4, maxWidth: "90%" },
  noteBy: { flexDirection: "row", alignItems: "center", gap: 4 },
  noteByText: { fontSize: 12.5, fontWeight: "600" },
  attachments: { gap: 6 },
  image: { width: 220, borderRadius: 12 },
  file: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, minWidth: 180 },
  fileName: { fontSize: 14, fontWeight: "500" },
  unsentStatus: { alignItems: "flex-end", gap: 4, marginTop: 3, paddingHorizontal: 4, maxWidth: "90%" },
  unsentActions: { flexDirection: "row", gap: 18 },
  textButton: { fontSize: 14, fontWeight: "600" },
  person: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: 260 },
  avatar: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: 14, fontWeight: "600" },
  personName: { fontSize: 16, fontWeight: "600" },
  about: { flexDirection: "row", alignItems: "center", gap: 4 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  standing: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, height: 36 },
  standingText: { fontSize: 14, fontWeight: "500" },
  face: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  faceText: { fontSize: 11, fontWeight: "600" },
  composerIos: { marginHorizontal: 10, marginTop: 6, borderWidth: 1, borderRadius: 20, overflow: "hidden" },
  composerAndroid: { marginHorizontal: 10, marginTop: 6, borderRadius: 24, overflow: "hidden" },
  tabs: { flexDirection: "row", gap: 18, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { paddingTop: 8, paddingBottom: 7, borderBottomWidth: 2, borderBottomColor: "transparent" },
  tabText: { fontSize: 14, fontWeight: "500" },
  files: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 10, paddingTop: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", height: 30, paddingHorizontal: 10, borderRadius: 15, borderWidth: StyleSheet.hairlineWidth },
  input: { fontSize: 16, lineHeight: 21, minHeight: 40, maxHeight: 140, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4, textAlignVertical: "top" },
  tools: { flexDirection: "row", alignItems: "center", paddingHorizontal: 6, paddingBottom: 6 },
  iconButton: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  draft: { flexDirection: "row", alignItems: "center", gap: 5, height: 30, paddingHorizontal: 11, borderRadius: 15, marginLeft: 4 },
  draftText: { fontSize: 13.5, fontWeight: "500" },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  notice: { paddingHorizontal: 20, paddingTop: 6 },
  replaced: { flexDirection: "row", gap: 12, alignItems: "center" },
  takeOver: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14, paddingRight: 8, paddingVertical: 8 },
  answering: { flex: 1 },
  takeOverButton: { height: 36, paddingHorizontal: 16, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  takeOverText: { fontSize: 15, fontWeight: "600" },
});
