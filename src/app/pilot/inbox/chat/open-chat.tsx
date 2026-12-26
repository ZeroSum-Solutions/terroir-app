"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { chatIdSchema, type Chat } from "@/domains/pilot/inbox/port";
import { memberIdSchema } from "@/domains/pilot/people/port";

import { focusIsFree } from "../../safety/free-focus";
import { useSettledPress } from "../../safety/settled-press";
import { SignedInOnly } from "../../safety/signed-in-only";
import { readInbox, sendInbox } from "../inbox-api";
import inbox from "../inbox.module.css";
import { nameOf, writeHref } from "../inbox-words";
import { RequestAnswer } from "../request-answer";
import { stops, Stopped } from "../stopped";
import { useWhileHere } from "../use-inbox-command";
import { AboutChat } from "./about-chat";
import styles from "./chat.module.css";
import { Composer } from "./composer";
import type { HeldChat } from "./held-chat";
import { MessageList } from "./message-list";
import { isUnsent } from "./outbox";
import { OutgoingList } from "./outgoing-list";
import { useChat } from "./use-chat";
import { useKeptFromLoss, useOutbox, type UseOutbox } from "./use-outbox";
import { WithPerson } from "./with-person";

const LIST = "/pilot/inbox";
const STANDS: Record<Chat["state"], string | null> = {
  open: null,
  waiting: "They haven’t answered yet. You can write again once they do.",
  request: "This is a request. They can’t see if you have read this.",
  closed: "You can read this chat, but you can’t write in it now.",
};

/** One chat of the signed-in person, by the id in the address, or a first message to the person in the address. */
export function ChatScreen() {
  const asked = useSearchParams();
  const id = chatIdSchema.safeParse(asked.get("id")).data;
  const memberId = memberIdSchema.safeParse(asked.get("with")).data;
  if (id === undefined && memberId === undefined) return <NoChat />;
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => (id !== undefined ? <Open key={`${accountId} ${id}`} chatId={id} accountId={accountId} check={check} />
        : <WithPerson key={`${accountId} ${memberId}`} memberId={memberId!} accountId={accountId} check={check} />)}
    </SignedInOnly>
  );
}

function NoChat() {
  return (
    <div className="grid justify-items-start gap-md">
      <p className="text-control">We can’t find that chat. You may have left it, or it isn’t there any more.</p>
      <Link href={LIST} className={SECONDARY_LINK}>Open your inbox</Link>
    </div>
  );
}

/** Tells the server how far the reader has seen, once the newest message is on the screen of a tab that is shown. */
function useSeen(held: HeldChat | null, accountId: string, isAtEnd: boolean) {
  const told = useRef<string | null>(null);
  const [chatId, unread, newest] = [held?.chat.chatId, held?.chat.unread ?? 0, held?.messages.at(-1)?.messageId];
  useEffect(() => {
    if (!isAtEnd || document.hidden || unread === 0 || !chatId || !newest || told.current === newest) return;
    told.current = newest;
    const command = { kind: "seen", chatId, messageId: newest } as const;
    void sendInbox({ version: 1, accountId, operationKey: crypto.randomUUID(), command }).then((sent) => {
      // Told again with the next read.
      if (!sent.ok) told.current = null;
    });
  }, [held, accountId, isAtEnd, chatId, unread, newest]);
}

type AskAgain = "yes" | "no" | "unreachable";
/**
 * Whether the reader may write another first message to this person, once their chat shows none any more. Only the server knows if
 * they took it back or a moderator hid it, and if that person can be written to at all. No until it has answered.
 */
function useAskAgain(memberId: string | null, accountId: string, check: unknown): AskAgain {
  const [may, setMay] = useState<AskAgain>("no");
  useEffect(() => {
    if (memberId === null) return;
    const stop = new AbortController();
    void readInbox({ view: "with", id: memberId }, accountId, stop.signal).then((sent) => {
      if (!stop.signal.aborted) setMay(sent.ok ? (sent.value.message === "as_request" ? "yes" : "no") : sent.code === "INBOX_NOT_FOUND" ? "unreachable" : "no");
    }, () => undefined);
    return () => stop.abort();
  }, [memberId, accountId, check]);
  useEffect(() => () => setMay("no"), [memberId]);
  return may;
}

/**
 * Where the chat shows that a message in doubt has arrived, its key settles that: it can't arrive a second time. Only once, as the
 * page opens. After that it may be the person who has stopped it.
 */
function useSettledOnOpening(held: HeldChat | null, { entries, sendAgain }: UseOutbox) {
  const isOpened = useRef(false);
  useEffect(() => {
    if (held === null || isOpened.current) return;
    isOpened.current = true;
    const isThere = (words: string | null) => words !== null && held.messages.some((one) => one.mine && one.state === "shown" && one.text === words);
    const arrived = entries.find(({ refused, command }) => refused?.code === "doubt" && isThere(command.text));
    if (arrived) queueMicrotask(() => sendAgain(arrived.operationKey));
  }, [held, entries, sendAgain]);
}

/** Reads the chat again because the reader asked for something, and takes them on from there: the button that they pressed may be gone. */
function useGoingOn(page: RefObject<HTMLElement | null>, again: () => Promise<void>) {
  const [came, setCame] = useState<{ to: "field" | "newest" } | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (came === null || !focusIsFree(null)) return;
    const place = came.to === "field" ? page.current?.querySelector("textarea") : [...page.current?.querySelectorAll<HTMLElement>("[data-message]") ?? []].at(-1);
    (retry.current ?? place)?.focus({ preventScroll: true });
  }, [came, page]);
  return { retry, readFor: (to: "field" | "newest") => void again().then(() => setCame({ to })) };
}

function Open({ chatId, accountId, check }: { chatId: string; accountId: string; check: unknown }) {
  const page = useRef<HTMLDivElement>(null);
  const { held, gone, task, problem, again, older, newest, removed } = useChat(chatId, accountId, check, () => page.current?.querySelector("dialog[open]") != null);
  const isMissing = gone || (held === null && problem?.code === "INBOX_NOT_FOUND");
  const outbox = useOutbox(accountId, `id=${chatId}`, () => void newest(), isMissing ? "missing" : held ? "there" : "unread");
  const unsent = isUnsent(outbox);
  // While the page can say what waits here, and offers to throw it away.
  useKeptFromLoss(unsent && (isMissing || held !== null));
  const [isAtEnd, setIsAtEnd] = useState(false);
  const router = useRouter();
  const whileHere = useWhileHere();
  /** The reader wants no more of this chat or this person, and what they wrote here goes too. */
  const leaveTo = (list: string) => {
    outbox.clear();
    whileHere(() => router.replace(list));
  };
  // A chat that is read again by itself can put another button under the finger. The place to write keeps its own place, and a
  // press on Send must not be lost.
  const settledPress = useSettledPress(`${held?.chat.state} ${held?.messages.at(-1)?.messageId} ${gone} ${problem?.words}`);
  useSeen(gone ? null : held, accountId, isAtEnd);
  const { shown, entries } = outbox;
  useEffect(() => { shown(held?.messages.map(({ messageId }) => messageId) ?? []); }, [shown, held, entries]);

  useSettledOnOpening(gone ? null : held, outbox);
  const { retry, readFor } = useGoingOn(page, again);

  // Whoever takes back their first message before an answer may write another one.
  const showsNone = held?.chat.state === "waiting" && held.next === null && held.messages.every((message) => !message.mine || message.state === "removed");
  const askAgain = useAskAgain(showsNone && held.chat.other.state !== "former" ? held.chat.other.memberId : null, accountId, check);

  if (problem && stops(problem)) return <Stopped refused={problem} />;
  if (isMissing && held === null) return <div className={styles.chat}><OutgoingList {...outbox} canSend={false} canWrite={false} /><NoChat /></div>;
  const failed = problem && (held === null || problem.task !== "older") ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}{held ? " What you see here may be old." : ""}</p>
      <PressButton ref={retry} onClick={() => readFor("newest")}>Try again</PressButton>
    </div>
  ) : null;
  if (held === null) return failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>;

  const { chat } = held;
  const name = nameOf(chat.other);
  const canWrite = !gone && (chat.state === "open" || askAgain === "yes");
  const mode = !canWrite ? null : chat.state === "open" ? "at_once" : entries.length > 0 ? null : "as_request";
  const canCarry = chat.state === "closed" && !gone && chat.other.state === "member";
  const stands = gone ? "This chat isn’t there any more. What you see stays until you close the page, so you can still report a message."
    : showsNone && askAgain === "unreachable" ? "You can’t write to them now." : STANDS[chat.state];
  const foot = (
    <>
      {failed}
      {stands && mode === null ? <p role="status" className="text-control text-ink-soft">{stands}</p> : null}
      {canCarry && chat.other.state === "member" ? <WriteAgain memberId={chat.other.memberId} carryTo={outbox.carryTo} /> : null}
      {chat.state === "request" && !gone
        ? <div className={styles.answer}><RequestAnswer chatId={chatId} accountId={accountId} name={name} unsent={unsent} onYes={() => readFor("field")} onNo={() => leaveTo(`${LIST}?view=requests`)} onMissing={() => void again()} /></div> : null}
    </>
  );
  return (
    <div ref={page} className={styles.chat} onClickCapture={(event) => { if (!(event.target as Element).closest("form")) settledPress(event); }}>
      <AboutChat chat={chat} accountId={accountId} gone={gone} unsent={unsent} onLeft={() => leaveTo(LIST)} />
      <MessageList held={held} accountId={accountId} name={name} gone={gone} isReadingOlder={task === "older"} older={older} olderProblem={problem?.task === "older" ? problem.words : null}
        onDeleted={(messageId) => { removed(messageId); void again(); }} onEnd={setIsAtEnd} onTheirWay={entries.length}
        foot={foot} dock={mode ? <Composer mode={mode} name={name} accountId={accountId} to={{ kind: "chat", chatId }} draft={outbox.draft} write={outbox.write} post={outbox.post} /> : null}>
        <OutgoingList {...outbox} canSend={canWrite || (chat.state === "request" && !gone)} canWrite={canWrite} takesPhotos={mode === "at_once"} canCarry={canCarry} />
      </MessageList>
    </div>
  );
}

/** The way to a new chat with the same person. In another tab it takes nothing along: what is kept in this one stays here. */
function WriteAgain({ memberId, carryTo }: { memberId: string; carryTo: (place: `with=${string}`) => void }) {
  return (
    <Link href={writeHref(memberId)} className={`${SECONDARY_LINK} justify-self-start`}
      onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) carryTo(`with=${memberId}`); }}>
      Write to them again
    </Link>
  );
}
