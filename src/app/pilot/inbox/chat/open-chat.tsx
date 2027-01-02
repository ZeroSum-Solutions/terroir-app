"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { chatIdSchema, isPageChat, isRoom, isTeamChat, type Chat } from "@/domains/pilot/inbox/port";
import { memberIdSchema } from "@/domains/pilot/people/port";

import { SignedInOnly } from "../../safety/signed-in-only";
import { GONE_HREF } from "../gone-message";
import inbox from "../inbox.module.css";
import { nameOf, pageListHref, writeHref, writeToPageHref } from "../inbox-words";
import { onceClosed } from "../once-closed";
import { RequestAnswer } from "../request-answer";
import { stops } from "../stopped";
import { useWhileHere } from "../use-inbox-command";
import { AboutChat } from "./about-chat";
import { AboutRoom } from "./about-room";
import { AboutTeamChat } from "./about-team-chat";
import styles from "./chat.module.css";
import { ClubRoom } from "./club-room";
import { Composer } from "./composer";
import { FirstMessage, NO_PAGE, type Goal } from "./first-message";
import { answeredBy } from "./held-chat";
import { MessageList } from "./message-list";
import { isUnsent } from "./outbox";
import { KeptHere, OutgoingList, showsUnsent, StoppedChat } from "./outgoing-list";
import { useAskAgain } from "./use-ask-again";
import { useChat } from "./use-chat";
import { useChatPress } from "./use-chat-press";
import { useGoingOn } from "./use-going-on";
import { useKeptFromLoss, useOutbox, type UseOutbox } from "./use-outbox";
import { useSeen } from "./use-seen";

const LIST = "/pilot/inbox";
const STANDS: Record<Chat["state"], string | null> = {
  open: null,
  waiting: "They haven’t answered yet. You can write again once they do.",
  request: "This is a request. They can’t see if you have read this.",
  closed: "You can read this chat, but you can’t write in it now.",
};
const CLUB_CLOSED = "This club is closed, so nobody can write here any more.";
/** The server says it the same way to somebody who was put out of a club as to everybody when a moderator hides that. */
const ROOM_GONE = "You aren’t in this room any more, or it isn’t there now.";
/** There may be no answers, and a reader who is on the page's team by now keeps them. */
const pageHidden = (losesAnswers: boolean) => `A moderator hid this producer’s page, so you can’t ${losesAnswers ? "read its answers or " : ""}write to it now.`;
const OWN_PAGE_HIDDEN = "A moderator hid this producer’s page, so nobody can answer here now. You can still read this.";
const TEAM_CLOSED = "Nobody can answer here now. This chat has ended, or they can’t be written to. You can still read it.";

/** One chat of the signed-in person, by the id in the address, or a first message to the person or the producer's page in the address, or the room of the club there. */
export function ChatScreen() {
  const asked = useSearchParams();
  const id = chatIdSchema.safeParse(asked.get("id")).data;
  const memberId = memberIdSchema.safeParse(asked.get("with")).data, pageId = chatIdSchema.safeParse(asked.get("page")).data;
  const goal: Goal | null = memberId !== undefined ? { kind: "member", id: memberId } : pageId !== undefined ? { kind: "page", id: pageId } : null;
  const clubId = chatIdSchema.safeParse(asked.get("club")).data;
  /** The chat that the page of a first message or of a club has led to, and the one that a first message has arrived in. */
  const [led, setLed] = useState<string | null>(null);
  const [made, setMade] = useState<{ chatId: string; check: number } | null>(null);
  const madeIn = made?.chatId;
  // Once that chat is left it is no news any more, also on the way back, nor once it is asked again who is here.
  useEffect(() => (id !== undefined && id === madeIn ? () => setMade(null) : undefined), [id, madeIn]);
  if (id === undefined && goal === null && clubId === undefined) return <NoChat />;
  return (
    <SignedInOnly why="Sign in to read and answer your messages.">
      {(accountId, check) => (
        <>
          {/* The page of the first message goes as soon as it has arrived, and this stays. */}
          <p role="status" className="sr-only">{id !== undefined && id === madeIn && made?.check === check ? "Your message was sent" : ""}</p>
          {id !== undefined ? <Open key={`${accountId} ${id}`} chatId={id} accountId={accountId} check={check} isLed={id === led} />
            : goal !== null ? <FirstMessage key={`${accountId} ${goal.kind} ${goal.id}`} to={goal} accountId={accountId} check={check} onLed={setLed} onMade={(chatId) => setMade({ chatId, check })} />
              : <ClubRoom key={`${accountId} ${clubId}`} clubId={clubId!} accountId={accountId} check={check} onLed={setLed} />}
        </>
      )}
    </SignedInOnly>
  );
}

function NoChat() {
  return (
    <div className="grid justify-items-start gap-md">
      <p data-heading tabIndex={-1} className="text-control focus-ring">We can’t find that chat. You may not be in it any more, or it isn’t there now.</p>
      <Link href={LIST} className={SECONDARY_LINK}>Open your inbox</Link>
      <Link href={GONE_HREF} prefetch={false} className={`${inbox.gone} focus-ring`}>Report a message that is gone</Link>
    </div>
  );
}

type OpenProps = { chatId: string; accountId: string; check: unknown; /** The reader comes here from its first message, or from its club. */ isLed: boolean; };
function Open({ chatId, accountId, check, isLed }: OpenProps) {
  const { page, around, retry, goOn, goOnAfter } = useGoingOn();
  const { held, gone, task, problem, again, older, newest, removed } = useChat(chatId, accountId, check, () => page.current?.querySelector("dialog[open]") != null);
  const isMissing = gone || (held === null && problem?.code === "INBOX_NOT_FOUND");
  const outbox = useOutbox(accountId, `id=${chatId}`, () => void newest(), isMissing || problem?.code === "SETUP_ACTOR_DISABLED" ? "missing" : held ? "there" : "unread", check);
  const unsent = isUnsent(outbox);
  // While the page can say that something waits here.
  useKeptFromLoss(unsent && showsUnsent(problem) && (held !== null || problem !== null));
  const router = useRouter();
  const whileHere = useWhileHere();
  /** The reader wants no more of this chat or this person, and what they wrote here goes too. */
  const leaveTo = (list: string) => {
    outbox.clear();
    whileHere(() => router.replace(list));
  };
  /** The same after an answer that may be slow. A sheet that was opened since would go too, with what is typed in it. */
  const answeredSo = (list: string) => {
    const sheet = page.current?.querySelector<HTMLDialogElement>("dialog[open]");
    if (!sheet) return leaveTo(list);
    outbox.clear();
    onceClosed(sheet, () => leaveTo(list));
  };
  const { shown, entries } = outbox;
  const onEnd = useSeen(gone ? null : held, accountId);
  const onDeleted = useCallback((messageId: string) => { removed(messageId); void again(); }, [removed, again]);
  const onApart = useCallback(() => void again(), [again]);
  /** Why a no changed nothing. The answer that shows the open chat takes the question away, with what it said. */
  const [said, setSaid] = useState("");
  const readFor = (to: "field" | "newest") => void goOnAfter(again(), to);
  useEffect(() => shown(held?.messages.map(({ messageId }) => messageId) ?? []), [shown, held, entries]);
  const isRead = held !== null;
  useEffect(() => { if (isLed && isRead) goOn("newest"); }, [isLed, isRead, goOn]);
  const outgoing = { ...outbox, change: (key: string) => { outbox.change(key); goOn("field"); } };

  // Whoever takes back their first message before an answer may write another one.
  const ofTwo = held === null || isRoom(held.chat) || isPageChat(held.chat) || isTeamChat(held.chat) ? null : held.chat;
  const showsNone = held?.chat.state === "waiting" && held.next === null && held.messages.every((message) => !message.mine || message.state === "removed");
  const isOver = held?.chat.state === "closed" && !gone;
  const asksOf: Goal | null = ofTwo && showsNone && ofTwo.other.state !== "former" ? { kind: "member", id: ofTwo.other.memberId }
    : isOver && isPageChat(held.chat) && held.chat.other.state === "page" ? { kind: "page", id: held.chat.other.pageId } : null;
  const askAgain = useAskAgain(asksOf, accountId, check);
  const settledPress = useChatPress(`${held?.chat.state} ${held?.messages.at(0)?.messageId} ${held?.messages.at(-1)?.messageId} ${held?.messages.length} ${gone} ${askAgain.may} ${askAgain.code} ${problem?.words}`, entries);

  if (problem && stops(problem)) return <StoppedChat refused={problem} outbox={outbox} page={{ ...around, onClickCapture: settledPress }} />;
  if (isMissing && held === null) return <div {...around} className={styles.chat} onClickCapture={settledPress}><OutgoingList {...outgoing} canSend={false} canWrite={false} /><NoChat /></div>;
  const failed = problem && (held === null || problem.task !== "older") ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}{held ? " What you see here may be old." : ""}</p>
      {held === null && unsent ? <KeptHere /> : null}
      <PressButton ref={retry} onClick={() => readFor("newest")}>Try again</PressButton>
    </div>
  ) : null;
  if (held === null) return <div {...around} className={styles.chat}>{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</div>;

  const { chat } = held;
  const name = nameOf(chat.other);
  const as = isTeamChat(chat) ? chat.as : null;
  const canWrite = !gone && (chat.state === "open" || (as !== null && chat.state === "waiting") || (ofTwo !== null && askAgain.may));
  const canWriteToPage = isPageChat(chat) && chat.state === "waiting" && !gone;
  const mode = canWriteToPage ? "to_page" : !canWrite ? null : chat.state === "open" || as !== null ? "at_once" : entries.length > 0 ? null : "as_request";
  /** Where the reader can write to them in another chat, once this one is over. */
  const next: Goal | null = !isOver ? null : ofTwo?.other.state === "member" ? { kind: "member", id: ofTwo.other.memberId } : askAgain.may ? asksOf : null;
  const canCarry = next !== null;
  const readsThem = held.messages.some(({ mine, state }) => !mine && state === "shown");
  const hasAnswer = isPageChat(chat) && chat.state !== "waiting" && chat.other.state === "page" && (held.next !== null || readsThem);
  // Another first message is on its way, and says itself how it stands.
  const stays = held.messages.length === 0 ? "" : ` What you see stays until you close the page${held.messages.some((message) => !message.mine && message.state === "shown" && answeredBy(held, message) === null) ? ", so you can still report a message" : ""}.`;
  const stands = gone ? `${isRoom(chat) ? ROOM_GONE : "This chat isn’t there any more."}${stays}`
    : showsNone && entries.length > 0 ? null : showsNone && askAgain.code === "INBOX_NOT_FOUND" ? "You can’t write to them now."
      : isRoom(chat) ? (chat.state === "closed" ? CLUB_CLOSED : null) : chat.other.state === "hidden_page" ? pageHidden(!readsThem && held.messages.some(({ mine, state }) => !mine && state === "removed")) : as !== null ? (chat.state === "closed" ? (as.hidden ? OWN_PAGE_HIDDEN : TEAM_CLOSED) : null) : chat.state === "closed" && held.messages.length === 0 ? "You can’t write in this chat now." : `${STANDS[chat.state] ?? ""}${(isPageChat(chat) && askAgain.code && NO_PAGE[askAgain.code] && ` ${NO_PAGE[askAgain.code]}`) || ""}`;
  const foot = (
    <>
      {failed}
      {said && chat.state === "open" && !gone ? <p role="status" className="text-control text-ink-soft">{said}</p> : null}
      {stands && mode === null ? <p role="status" className="text-control text-ink-soft">{stands}</p> : null}
      {next ? <WriteAgain to={next} carryTo={outbox.carryTo} /> : null}
      {chat.state === "request" && !gone
        ? <div className={styles.answer}><RequestAnswer chatId={chatId} accountId={accountId} name={name} unsent={unsent} rest={outbox.rest}
            onYes={() => readFor("field")} onNo={() => answeredSo(`${LIST}?view=requests`)} onMissing={(why, isOpen) => { setSaid(isOpen ? why : ""); readFor("newest"); }} /></div> : null}
    </>
  );
  return (
    <div {...around} className={styles.chat} onClickCapture={settledPress}>
      {mode ? <button type="button" className="shell-skip focus-ring" onClick={() => page.current?.querySelector("textarea")?.focus()}>Go to the place to write</button> : null}
      {isRoom(chat) ? <AboutRoom room={chat} gone={gone} /> : isTeamChat(chat) ? <AboutTeamChat chat={chat} accountId={accountId} gone={gone} onBlocked={() => leaveTo(pageListHref(chat.as.pageId))} /> : <AboutChat chat={chat} accountId={accountId} gone={gone} unsent={unsent} isTakenBack={showsNone} hasAnswer={hasAnswer} rest={outbox.rest} onLeft={() => answeredSo(LIST)} onBlocked={() => leaveTo(LIST)} />}
      <MessageList held={held} accountId={accountId} name={name} gone={gone} isReadingOlder={task === "older"} older={older} olderProblem={problem?.task === "older" ? problem.words : null}
        onDeleted={onDeleted} onApart={onApart} onEnd={onEnd} onTheirWay={entries.length}
        foot={foot} dock={mode ? <Composer mode={mode} as={as?.name} name={name} accountId={accountId} to={isRoom(chat) ? { kind: "room", chatId, from: held.me } : isTeamChat(chat) ? { kind: "as_page", chatId, from: held.me } : { kind: "chat", chatId }} draft={outbox.draft} write={outbox.write} wine={outbox.wine ?? null} choose={outbox.choose} post={(command) => { setSaid(""); outbox.post(command); }} /> : null}>
        <OutgoingList {...outgoing} canSend={canWrite || canWriteToPage || (chat.state === "request" && !gone)} canWrite={canWrite || canWriteToPage} takesPhotos={mode === "at_once"} canCarry={canCarry} canSettle={chat.state === "waiting" && !gone} />
      </MessageList>
    </div>
  );
}

/** The way to a new chat with the same person or page. In another tab it takes nothing along: what is kept in this one stays here. */
function WriteAgain({ to: { kind, id }, carryTo }: { to: Goal; carryTo: UseOutbox["carryTo"] }) {
  const isPage = kind === "page";
  return (
    <Link href={isPage ? writeToPageHref(id) : writeHref(id)} className={`${SECONDARY_LINK} justify-self-start`}
      onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) carryTo(isPage ? `page=${id}` : `with=${id}`); }}>
      {isPage ? "Write to this page again" : "Write to them again"}
    </Link>
  );
}
