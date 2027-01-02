"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { INBOX_PAGE, isTeamChat } from "@/domains/pilot/inbox/port";

import { readInbox, stillRefused, type Refused, type Sent } from "../inbox-api";
import { useRecheckOnce } from "../use-inbox-list";
import { usePoll, type Pace } from "../use-poll";
import { answeredBy, withNewest, withOlder, type ChatAnswer, type HeldChat } from "./held-chat";

/** Somebody who is busy on the page sees a message within ten seconds, on a line that answers. After two minutes without a touch it can take half a minute. */
const CHAT_PACE: Pace = { busyMs: 4_000, idleMs: 30_000 };
/** How often a page that goes further back than one answer is read again whole, so that what was deleted leaves the older part too. */
const WHOLE_EVERY_MS = 30_000;

/** `quiet` is a read that nobody asked for. `newest` is the same one, and doesn't wait for one that began before. */
type Task = "all" | "older" | "quiet" | "newest";
export type OpenChat = {
  /** Null until the first read has answered. */ held: HeldChat | null;
  /** The server doesn't show this chat any more. What was read before stays on the page of the same profile, so that it can still be reported. */ gone: boolean;
  task: "all" | "older" | null; problem: (Refused & { task: Task }) | null;
  /** Reads what the page holds again, as far back as it goes. */ again: () => Promise<void>;
  /** Reads the messages before those on the page. The answer puts them there, so the caller can keep the place of what is being read. */
  older: () => Promise<(() => void) | null>;
  /** Reads the newest messages now, because one was just added. */ newest: () => Promise<void>;
  /** The server has just deleted this message. */ removed: (messageId: string) => void;
};

/**
 * Whether the page of a chat that isn't there any more may stay for a report. The account can be the same and the profile a new one,
 * so its member id has to be the one that read the chat. A request also goes when its message was deleted, and then there is nothing
 * to report: the server lists what can be, for the profile that is open now. What was written to a producer's page stays only for
 * somebody who still runs that, and when nobody has answered it can go as a request does.
 */
async function mayStay(before: HeldChat, accountId: string, signal: AbortSignal): Promise<Sent<boolean>> {
  const { me, chat, messages } = before;
  if (chat.state !== "request") {
    const now = await readInbox({ view: "counts" }, accountId, signal);
    if (!now.ok) return now;
    const isTheirs = now.value.me === me && (!isTeamChat(chat) || now.value.pages?.some(({ pageId }) => pageId === chat.as.pageId) === true);
    if (!isTheirs || !isTeamChat(chat) || messages.some((message) => answeredBy(before, message) !== null)) return { ok: true, value: isTheirs };
  }
  const held = new Set(messages.map(({ messageId }) => messageId));
  let after: string | undefined;
  do {
    const sent = await readInbox({ view: "received", after }, accountId, signal);
    if (!sent.ok) return sent;
    if (sent.value.rows.some(({ messageId }) => held.has(messageId))) return { ok: true, value: true };
    after = sent.value.next ?? undefined;
  } while (after !== undefined);
  return { ok: true, value: false };
}

/**
 * One chat, read again from the start each time `check` changes and every few seconds after that. While `isHeld` says so, the page
 * stays as it is: a sheet that is open on a message would go with the message, and what is typed in it too.
 */
export function useChat(chatId: string, accountId: string, check: unknown, isHeld: () => boolean): OpenChat {
  const [held, setHeld] = useState<HeldChat | null>(null);
  const [gone, setGone] = useState(false);
  const [task, setTask] = useState<OpenChat["task"]>("all");
  const [problem, setProblem] = useState<OpenChat["problem"]>(null);
  const shown = useRef<HeldChat | null>(null);
  const reading = useRef<{ stop: AbortController; kind: Task } | null>(null);
  /** The whole page is to be read again, and no answer to that was kept yet. Until then every read that can be kept goes as far back as the page does. */
  const owes = useRef(false);
  /** When the whole page was last read. */
  const wholeAt = useRef(0);
  const recheck = useRecheckOnce();
  const holds = useRef(isHeld);
  useEffect(() => { holds.current = isHeld; });

  const read = useCallback(async (kind: Task): Promise<HeldChat | null> => {
    // One that the person waits for is on its way already.
    if (kind === "quiet" && reading.current) return null;
    reading.current?.stop.abort();
    const stop = new AbortController();
    reading.current = { stop, kind };
    if (kind === "all" || kind === "older") {
      setTask(kind);
      // A refusal that stands in place of the page stays until the answer is there: what the person is at would go with it.
      setProblem((said) => (shown.current === null && said !== null && said.code !== "unknown" ? said : null));
    }
    if (kind === "all") owes.current = true;
    // The newest answer says nothing of what lies before it.
    if (kind === "quiet" && (shown.current?.messages.length ?? 0) > INBOX_PAGE && Date.now() - wholeAt.current >= WHOLE_EVERY_MS) owes.current = true;
    const isWhole = owes.current && (kind === "all" || (kind !== "older" && !holds.current()));
    const before = shown.current;
    let next: HeldChat | null = isWhole ? null : before;
    // As far back as the page went, by the time of its oldest message: some of them may be gone.
    const from = isWhole ? before?.messages.at(0)?.at : undefined;
    try {
      do {
        const cursor = kind === "older" || (isWhole && next !== null) ? next?.next ?? undefined : undefined;
        let isGone = false;
        let sent: Sent<ChatAnswer> = await readInbox({ view: "chat", id: chatId, before: cursor }, accountId, stop.signal);
        if (!sent.ok && sent.code === "INBOX_NOT_FOUND" && before !== null) {
          // That is also what somebody else hears who has signed in since, and the same person under a new profile.
          const stays = await mayStay(before, accountId, stop.signal);
          if (stays.ok) isGone = stays.value;
          else sent = stays;
        }
        if (stop.signal.aborted) return null;
        recheck(sent.ok ? null : sent.code);
        if (!sent.ok) {
          reading.current = null;
          if (isGone) setGone(true);
          else if (sent.code !== "unknown") { shown.current = null; setHeld(null); }
          // What the person asked for and didn't get stays said while nothing else is known.
          const isQuiet = (kind === "quiet" || kind === "newest") && sent.code === "unknown";
          const failed = { ...sent, task: kind };
          setProblem((said) => (isGone ? null : (isQuiet && said?.task === "older") || (shown.current === null && stillRefused(said, sent)) ? said : failed));
          setTask(null);
          return null;
        }
        next = cursor === undefined || next === null ? withNewest(next, sent.value) : withOlder(next, sent.value);
      } while (isWhole && from !== undefined && next.next !== null && (next.messages.at(0)?.at ?? "") > from);
    } catch {
      // Stopped by a newer read, or because the page went.
      return null;
    }
    reading.current = null;
    setTask(null);
    setProblem((said) => (kind !== "all" && said?.task === "older" && said.code === "unknown" ? said : null));
    // The next read has all of this.
    if (kind !== "older" && holds.current()) return null;
    if (isWhole) {
      owes.current = false;
      wholeAt.current = Date.now();
    }
    setGone(false);
    return next;
  }, [chatId, accountId, recheck]);

  const keep = useCallback((next: HeldChat | null) => {
    if (next === null) return;
    shown.current = next;
    setHeld(next);
  }, []);
  const again = useCallback(async () => keep(await read("all")), [keep, read]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void again(); });
    return () => {
      left = true;
      reading.current?.stop.abort();
      reading.current = null;
    };
  }, [again, check]);
  usePoll(useCallback(async () => keep(await read("quiet")), [keep, read]), CHAT_PACE);

  const older = useCallback(async () => {
    const next = await read("older");
    return next && (() => keep(next));
  }, [keep, read]);
  // What the person waits for goes first: the whole page is read again anew, and after older messages the next read has the newest.
  const newest = useCallback(async () => {
    const running = reading.current?.kind;
    if (running !== "older") keep(await read(running === "all" ? "all" : "newest"));
  }, [keep, read]);
  // Said here as well, because the server doesn't show it again when the chat is gone.
  const removed = useCallback((messageId: string) => {
    const now = shown.current;
    if (now) keep({ ...now, messages: now.messages.map((one) => (one.messageId !== messageId ? one : { messageId, mine: one.mine, at: one.at, state: "removed", ...("by" in one ? { by: one.by } : {}) })) });
  }, [keep]);
  return { held, gone, task, problem, again, older, newest, removed };
}
