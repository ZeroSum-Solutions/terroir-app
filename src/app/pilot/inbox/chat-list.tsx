"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { isPageChat, isRoom } from "@/domains/pilot/inbox/port";

import { focusIsFree } from "../safety/free-focus";
import { useSettledPress } from "../safety/settled-press";
import {
  categoriesForView,
  countInboxCategories,
  filterInboxByCategory,
  hasHiddenNewNotice,
  INBOX_FILTER_COPY,
  INBOX_FILTER_MIN_ROWS,
  InboxFilterBar,
  indexInboxRows,
  matchInboxSearch,
} from "./chat-list-filters";
import { GoneMessage, useWriters } from "./gone-message";
import styles from "./inbox.module.css";
import { chatHref, countWords, kindOf, lastLine, nameOf, standOf, when, type ChatRow, type TeamRow } from "./inbox-words";
import { noticeWords, type NoticeRow } from "./notice-words";
import { onceClosed } from "./once-closed";
import { RequestCard } from "./request-card";
import { stops, Stopped } from "./stopped";
import { useFocusKept } from "./use-focus-kept";
import { useWhileHere } from "./use-inbox-command";
import { rowId, useInboxList, type ListView, type WhichList } from "./use-inbox-list";
import { useNoticesSeen } from "./use-notices-seen";

const WORDS = {
  chats: { title: "Chats", empty: "No chats yet. When you write to somebody, or say yes to a request, the chat is here.", older: "Show earlier chats" },
  requests: { title: "Requests", empty: "No requests. When somebody you don’t follow writes to you, their first message waits here.", older: "Show earlier requests" },
  notices: { title: "Notices", empty: "No notices. When somebody follows you, or comments on your post, it says so here.", older: "Show earlier notices" },
  received: { title: "Messages that are gone", empty: "No messages. When a chat is gone, what the other person wrote to you in the last 30 days is listed here.", older: "Show earlier messages" },
  page_chats: { title: "Messages to this producer", empty: "No messages here. When somebody writes to this producer, it is here for the team.", older: "Show earlier chats" },
} as const satisfies Record<ListView, { title: string; empty: string; older: string }>;

export type ChatListProps = WhichList & { accountId: string; check: unknown; /** Something here waits no more. */ onAnswered: () => void };
/** The reader's chats, their requests with the answer beside each, their notices, what they can still report, or what people wrote to a page that they run. */
export function ChatList({ accountId, check, onAnswered, ...which }: ChatListProps) {
  const { view } = which;
  const page = useRef<HTMLElement>(null);
  const items = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const beforeOlder = useRef<ReadonlySet<string> | null>(null);
  const restoreFocus = useRef(false);
  const isHeld = () => items.current?.querySelector("dialog[open]") != null;
  const { rows, isHidden, more, task, problem, read, drop } = useInboxList(which, accountId, check, isHeld);
  const writers = useWriters(rows);
  const router = useRouter();
  // Here and not in the card, which a read may take away while its answer is on the way.
  const whileHere = useWhileHere();
  const [prevView, setPrevView] = useState(view);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  if (prevView !== view) {
    setPrevView(view);
    setQuery("");
    setCategory("all");
  }
  const loadedRows = useMemo(() => rows ?? [], [rows]);
  // Primitive key keeps indexInboxRows memoized across keystrokes; only `received` rows use writer numbers.
  const receivedWriterKey = view === "received"
    ? loadedRows.map((row) => ("messageId" in row ? (writers(row) ?? "") : "")).join("\0")
    : "";
  const indexed = useMemo(
    () => indexInboxRows(loadedRows, receivedWriterKey ? receivedWriterKey.split("\0") : null, view === "page_chats"),
    [loadedRows, receivedWriterKey, view],
  );
  const searchMatched = useMemo(() => matchInboxSearch(indexed, query), [indexed, query]);
  const hiddenNewNotice = view === "notices" && (query !== "" || category !== "all") && hasHiddenNewNotice(indexed, searchMatched, category);
  const fresh = useNoticesSeen(page, hiddenNewNotice ? null : rows, accountId, onAnswered);
  /** `gone` is the request that these words are about, when it left the list by itself. */
  const [{ words: said, gone }, setSaid] = useState<{ words: string; gone?: string }>({ words: "" });
  // It can come back by itself too.
  if (gone !== undefined && rows?.some((row) => rowId(row) === gone)) setSaid({ words: "" });
  /** The last answer that may not have been saved. When a later read has no such request any more, that says what became of it. */
  const [unsure, setUnsure] = useState<{ chatId: string; at: string; answer: "yes" | "no" } | null>(null);
  const [settled, setSettled] = useState<object | null>(null);
  /** Of a request that has left the list. One that is older than all of these may wait on the next page. */
  const goneWords = (at: string) => (more && !rows?.some((row) => row.at < at) ? "That request isn’t on this page any more." : "That request isn’t waiting any more.");
  if (unsure !== null && rows !== null && !rows.some((row) => rowId(row) === unsure.chatId)) {
    setSaid({ words: `${goneWords(unsure.at)}${unsure.answer === "yes" ? " If your yes was saved, the chat is with your chats." : ""}`, gone: unsure.chatId });
    setUnsure(null);
    setSettled({});
  }
  /** What the reader asked for is read, with the first row that it brought. */
  const [came, setCame] = useState<{ task: "all" | "older"; first: string | null } | null>(null);
  /** A row has just gone by the reader's own hand. */
  const [left, setLeft] = useState<object | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  /** The words in place of the rows, when there are none. */
  const none = useRef<HTMLParagraphElement>(null);
  const older = useRef<HTMLButtonElement>(null);

  const categories = useMemo(() => categoriesForView(view), [view]);
  const totalCategoryCounts = useMemo(
    () => countInboxCategories(indexed, categories, fresh),
    [indexed, categories, fresh],
  );
  const matchedCategoryCounts = useMemo(
    () => countInboxCategories(searchMatched, categories, fresh),
    [searchMatched, categories, fresh],
  );
  const visibleEntries = useMemo(
    () => filterInboxByCategory(searchMatched, category, categories, fresh),
    [searchMatched, category, categories, fresh],
  );
  const visibleRows = useMemo(() => visibleEntries.map((entry) => entry.row), [visibleEntries]);

  const hasQuery = query.trim().length > 0;
  const hasActiveFilter = query !== "" || category !== "all";
  const showControls = rows !== null && (loadedRows.length >= INBOX_FILTER_MIN_ROWS || hasActiveFilter);
  const presentCategories = useMemo(
    () => categories.filter((choice) => (totalCategoryCounts[choice.id] ?? 0) > 0 || category === choice.id),
    [categories, totalCategoryCounts, category],
  );
  const showCategory = showControls && categories.length > 0 && (presentCategories.length >= (view === "page_chats" ? 1 : 2) || category !== "all");
  const categoryOptions = useMemo(
    () => presentCategories.map((choice) => ({ id: choice.id, label: choice.label, count: matchedCategoryCounts[choice.id] ?? 0 })),
    [presentCategories, matchedCategoryCounts],
  );

  // A list that is read again by itself can put another chat under the finger, and so can a filter that hides one or comes up above them.
  const settledPress = useSettledPress(`${rows && visibleRows.map(rowId)} ${showCategory} ${isHidden} ${problem?.words} ${said} ${query} ${category}`);
  /** Where somebody goes on whose search field or filter went, or what they cleared. */
  const searchPlace = useCallback(() => searchRef.current ?? items.current?.querySelector<HTMLElement>("[data-row]") ?? none.current ?? status.current, []);

  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    searchPlace()?.focus();
  }, [query, category, showControls, searchPlace]);

  // The button that was pressed may be gone, so the reader goes on at the first row it brought, or at what they can press now.
  useEffect(() => {
    if (came === null) return;
    const prevVisible = beforeOlder.current;
    beforeOlder.current = null;
    if (!focusIsFree(older.current)) return;
    const row = (which: string) => items.current?.querySelector<HTMLElement>(which);
    const firstVisibleNew = prevVisible
      ? [...(items.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].find((el) => el.dataset.row !== undefined && !prevVisible.has(el.dataset.row)) ?? null
      : null;
    const allRows = items.current?.querySelectorAll<HTMLElement>("[data-row]");
    const place = (prevVisible ? firstVisibleNew : came.first === null ? null : row(`[data-row="${CSS.escape(came.first)}"]`))
      ?? retry.current
      ?? (came.task === "older" ? older.current : null)
      ?? (came.task === "older" ? allRows?.[allRows.length - 1] : row("[data-row]"))
      ?? (prevVisible ? searchRef.current : null)
      ?? none.current
      ?? status.current;
    // The way to try again stands below its problem, which may be lower than the button was.
    place?.focus({ preventScroll: place !== retry.current });
  }, [came]);
  // Once the sheet that it went through has closed: nothing behind an open one takes the focus.
  useEffect(() => { if (left !== null) status.current?.focus(); }, [left]);
  // A read did this, and not the reader, who may be further down.
  useEffect(() => { if (settled !== null && focusIsFree(null)) status.current?.focus({ preventScroll: true }); }, [settled]);
  // What has the focus can also go with a read that nobody asked for: a problem that has passed, a collapsed filter, or the row itself.
  const { around, asked } = useFocusKept(page, "[data-row], [data-foot], [data-filter]", (part) => {
    if (part?.matches("[data-filter]")) return searchPlace()?.focus({ preventScroll: true });
    // Only something in it has gone, as a name does that is hidden now.
    if (part?.matches("[data-row]") && part.isConnected) return part.focus({ preventScroll: true });
    // A request can go by itself while the reader is busy with it. After a refusal all of them go, and may be back soon.
    if (view === "requests" && rows !== null && part?.matches("[data-row]")) {
      setSaid({ words: goneWords(part.dataset.at ?? ""), gone: part.dataset.row });
      return status.current?.focus({ preventScroll: true });
    }
    const all = items.current?.querySelectorAll<HTMLElement>("[data-row]");
    // The button for more rests while the whole list is read, and takes no focus then.
    const foot = part?.matches("[data-foot]") ? (older.current?.disabled ? null : older.current) ?? all?.[all.length - 1] : null;
    (foot ?? all?.[0] ?? retry.current ?? none.current ?? status.current)?.focus({ preventScroll: true });
  });

  async function readOn(taskKind: "all" | "older") {
    setSaid({ words: "" });
    beforeOlder.current = taskKind === "older" && hasActiveFilter ? new Set(visibleEntries.map((entry) => entry.id)) : null;
    const first = await asked(read(taskKind));
    setCame({ task: taskKind, first: first && rowId(first) });
  }

  function clearQuery() {
    restoreFocus.current = true;
    setQuery("");
  }

  function clearAll() {
    restoreFocus.current = true;
    setQuery("");
    setCategory("all");
  }

  /** It is no request any more. A sheet that was opened on it since stays, with what is typed in it, and the row goes once that has closed. */
  function answered(chatId: string, words: string) {
    const row = items.current?.querySelector(`[data-row="${CSS.escape(chatId)}"]`);
    const sheet = row?.querySelector<HTMLDialogElement>("dialog[open]");
    const go = () => {
      const stayed = row !== null && focusIsFree(row);
      drop(chatId);
      if (stayed) setLeft({});
    };
    setSaid({ words });
    setUnsure((now) => (now?.chatId === chatId ? null : now));
    onAnswered();
    if (sheet) onceClosed(sheet, go);
    else go();
  }

  /** They may be blocked or muted now. Only the server knows, so all of it is read again. */
  function maybeOut({ chatId, at }: ChatRow) {
    setUnsure({ chatId, at, answer: "no" });
    onAnswered();
    void read("all");
  }

  function opened(chatId: string) {
    // Going there would take away a sheet that is open on any of them.
    if (isHeld()) answered(chatId, "You said yes. The chat is with your chats now.");
    else router.push(chatHref(chatId));
  }

  // The counts say the same in place of the whole page, as soon as they are answered.
  if (problem && stops(problem)) return <Stopped refused={problem} />;
  const words = WORDS[view];
  const copy = INBOX_FILTER_COPY[view];
  // Where the button for them was, which may be far below.
  const isAtFoot = more && problem?.task === "older";
  const failed = problem ? (
    <div data-foot={isAtFoot || undefined} className={`${isAtFoot ? "mt-md" : "mb-md"} grid justify-items-start gap-sm`}>
      <p role="alert" className={`${styles.problem} text-control`}>{problem.words}{rows?.length ? " What you see here may be old." : ""}</p>
      <PressButton ref={retry} onClick={() => void readOn(problem.task === "older" ? "older" : "all")}>Try again</PressButton>
    </div>
  ) : null;

  const filterPhrase = category === "all" ? "this search" : hasQuery ? "these filters" : "this filter";
  /** No words while there may be some after all: a page that could hold them is on its way, or the last read failed. */
  const nothing = problem || (more && task === "all") ? "" : more ? "Nothing newer to show." : isHidden ? "No messages here." : words.empty;
  const emptyFiltered = loadedRows.length === 0
    ? nothing
    : problem !== null
      ? isAtFoot
        ? `No loaded ${copy.singular} matches ${filterPhrase}. Try again below to load earlier ones, or clear filters.`
        : `No loaded ${copy.singular} matches ${filterPhrase}. Try again above to refresh, or clear filters.`
      : more
        ? `No loaded ${copy.singular} matches ${filterPhrase}. Use “${words.older}” below to check earlier ones, or clear filters.`
        : `No loaded ${copy.singular} matches ${filterPhrase}.`;
  const liveFilterStatus = !hasActiveFilter || rows === null ? ""
    : visibleRows.length === 0 ? emptyFiltered
    : `Showing ${visibleRows.length} of ${loadedRows.length} loaded ${loadedRows.length === 1 ? copy.singular : copy.plural}`;
  const clearButtonLabel = category === "all" ? "Clear search" : "Clear filters";

  return (
    <section {...around} aria-label={words.title} onClickCapture={settledPress}>
      {view === "requests" && rows?.length ? <p className="mb-sm text-control text-ink-soft">These people wrote to you and wait for your yes. They can’t see if you have read it.</p> : null}
      {view === "page_chats" && (isHidden || rows?.length) ? <p className="mb-sm text-control text-ink-soft">{isHidden ? `A moderator hid this page, so nobody can write to it or answer here now.${rows?.length ? " You can still read what was written." : ""}` : "These people wrote to the page, not to you alone. They never learn who of you answers."}</p> : null}
      {view === "received" ? <h2 tabIndex={-1} className="mb-xs text-control font-semibold focus-ring">{words.title}</h2> : null}
      {view === "received" && rows?.length ? <p className="mb-sm text-control text-ink-soft">Somebody wrote these to you, and no chat shows them now. Perhaps one of you isn’t in it any more, one of you blocked the other, or they have no profile any more.{rows.some((row) => "page" in row) ? " A producer’s answers also go when a moderator acts on their page." : ""} We can’t show the words here. A moderator who gets your report can read them.</p> : null}
      <p ref={status} role="status" tabIndex={-1} className="mb-sm text-control focus-ring empty:mb-0">{said || (rows === null && task !== null ? "Loading…" : "")}</p>
      <p aria-live="polite" aria-atomic="true" className="sr-only">{liveFilterStatus}</p>
      {isAtFoot ? null : failed}
      {showControls ? (
        <InboxFilterBar
          view={view}
          searchRef={searchRef}
          query={query}
          onQuery={setQuery}
          onClearQuery={clearQuery}
          category={category}
          onCategory={setCategory}
          showCategory={showCategory}
          categoryOptions={categoryOptions}
          totalMatchedCount={searchMatched.length}
        />
      ) : null}
      {liveFilterStatus && visibleRows.length > 0 ? (
        <p aria-hidden="true" className="mb-sm text-body-sm text-ink-soft">{liveFilterStatus}</p>
      ) : null}
      {rows && visibleRows.length > 0 ? (
        <ul ref={items} className={view === "requests" || view === "received" ? styles.requests : styles.chats}>
          {visibleRows.map((row) => (
            <li key={rowId(row)} data-row={rowId(row)} data-at={row.at} tabIndex={-1} className="focus-ring">
              {"noticeId" in row ? <NoticeLink row={row} isNew={row.isNew || fresh.has(row.noticeId)} /> : "messageId" in row ? <GoneMessage row={row} writer={writers(row)} accountId={accountId} /> : view === "chats" || view === "page_chats" || isRoom(row) || isPageChat(row) ? <ChatLink row={row} ofTeam={view === "page_chats"} /> : <RequestCard row={row} accountId={accountId} onYes={() => whileHere(() => opened(row.chatId))}
                onUnsure={(answer) => setUnsure({ chatId: row.chatId, at: row.at, answer })} onGone={(why) => answered(row.chatId, why)}
                onBlocked={() => answered(row.chatId, "They are blocked, and their message is out of your inbox.")}
                onMuted={() => answered(row.chatId, "They are muted, and their request is out of your list.")} onMaybeOut={() => maybeOut(row)} />}
            </li>
          ))}
        </ul>
      ) : rows && hasActiveFilter && loadedRows.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-sm rounded-card border border-rule bg-surface-raised p-md">
          <p ref={none} tabIndex={-1} className="text-control text-ink-soft focus-ring">{emptyFiltered}</p>
          <PressButton size="sm" onClick={clearAll}>{clearButtonLabel}</PressButton>
        </div>
      ) : rows && nothing ? <p ref={none} tabIndex={-1} className="text-control focus-ring">{nothing}</p> : null}
      {isAtFoot ? failed : more ? <PressButton ref={older} className="mt-md" busy={task === "older"} disabled={task !== null} onClick={() => void readOn("older")}>{words.older}</PressButton> : null}
    </section>
  );
}

function ChatLink({ row, ofTeam }: { row: ChatRow | TeamRow; /** The reader is on the team of the page that it was written to. */ ofTeam: boolean }) {
  const { last } = row;
  const stands = [kindOf(row), standOf(row, ofTeam)].filter(Boolean).join(" · ");
  const by = last?.state !== "shown" ? null : last.mine ? "You: " : "by" in last && last.by !== null ? <><bdi>{nameOf(last.by)}</bdi>: </> : null;
  return (
    <Link href={chatHref(row.chatId)} prefetch={false} className={`${styles.chat} focus-ring`}>
      <span className={styles.chatHead}>
        <bdi className={styles.name}>{nameOf(row.other)}</bdi>
        <span className={styles.time}>{when(row.at)}</span>
      </span>
      <span className={styles.chatLine}>
        <span className={styles.last} data-unread={row.unread > 0 || undefined}>{by}<bdi>{lastLine(row)}</bdi></span>
        {row.unread > 0 ? <span className={styles.count}>{countWords(row.unread)}<span className="sr-only"> new</span></span> : null}
      </span>
      {stands ? <span className={styles.state}>{stands}</span> : null}
    </Link>
  );
}

function NoticeLink({ row, isNew }: { row: NoticeRow; isNew: boolean }) {
  const { name, words, href } = noticeWords(row);
  return (
    <Link href={href} prefetch={false} className={`${styles.chat} focus-ring`}>
      <span className={styles.notice} data-unread={isNew || undefined}>{isNew ? <span className="sr-only">New: </span> : null}{name !== null ? <><bdi>{name}</bdi> {words}</> : words}</span>
      <span className={styles.time}>{when(row.at)}</span>
    </Link>
  );
}
