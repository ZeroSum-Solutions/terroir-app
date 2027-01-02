"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { InboxRead } from "@/domains/pilot/inbox/port";

import { ASK_AGAIN_MS, readInbox, stillRefused, type Refused } from "../inbox-api";
import inbox from "../inbox.module.css";
import { chatHref, nameOf, pageHref } from "../inbox-words";
import { stops } from "../stopped";
import { useRecheckOnce } from "../use-inbox-list";
import { Composer } from "./composer";
import styles from "./chat.module.css";
import { isUnsent } from "./outbox";
import { KeptHere, OutgoingList, showsUnsent, StoppedChat } from "./outgoing-list";
import { useChatPress } from "./use-chat-press";
import { useGoingOn } from "./use-going-on";
import { useKeptFromLoss, useOutbox } from "./use-outbox";

/** A person, by member id, or a producer's page. */
export type Goal = { kind: "member" | "page"; id: string };
export type FirstMessageProps = {
  to: Goal; accountId: string; check: unknown; /** There is a chat, and the page goes there. */ onLed: (chatId: string) => void;
  /** The first message has arrived in it. */ onMade: (chatId: string) => void;
};
/** Why nobody can write to this page now, by the refusal. */
export const NO_PAGE: Partial<Record<Refused["code"], string>> = {
  PRODUCER_NOT_FOUND: "We can’t find this producer’s page. It may have been removed.",
  PRODUCER_NO_TEAM: "Nobody runs this page now, so nobody would read what you write.",
  INBOX_SELF: "You are on the team of this page, so you can’t write to it.",
};

/** A first message to a person or to a producer's page. When there is a chat with them already, this is the way to it. */
export function FirstMessage({ to: { kind, id }, accountId, check, onLed, onMade }: FirstMessageProps) {
  const [found, setFound] = useState<InboxRead<"with" | "with_page"> | null>(null);
  const [problem, setProblem] = useState<Refused | null>(null);
  const [tries, setTries] = useState(0);
  const router = useRouter();
  const recheck = useRecheckOnce();
  const [chatId, setChatId] = useState<string | null>(null);
  const outbox = useOutbox(accountId, kind === "page" ? `page=${id}` : `with=${id}`, (sent) => {
    if (!sent) return setTries((count) => count + 1);
    onMade(sent.chatId);
    setChatId(sent.chatId);
  }, problem?.code === "SETUP_ACTOR_DISABLED" ? "missing" : "there", check);
  const { moveTo } = outbox;
  const unsent = isUnsent(outbox);
  useKeptFromLoss(unsent && showsUnsent(problem) && (found !== null || problem !== null));
  const { around, goOn } = useGoingOn();
  const outgoing = { ...outbox, change: (key: string) => { outbox.change(key); goOn("field"); } };
  const settledPress = useChatPress(`${found?.message} ${problem?.words}`, outbox.entries);
  // What was typed here, or not sent, goes along.
  useEffect(() => {
    if (chatId === null) return;
    moveTo(`id=${chatId}`);
    onLed(chatId);
    router.replace(chatHref(chatId));
  }, [chatId, moveTo, router, onLed]);

  useEffect(() => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    void readInbox(kind === "page" ? { view: "with_page", pageId: id } : { view: "with", id }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      recheck(sent.ok ? null : sent.code);
      if (sent.ok && sent.value.chatId !== null) return setChatId(sent.value.chatId);
      setProblem((said) => (sent.ok ? null : stillRefused(said, sent) ? said : sent));
      if (sent.ok) setFound(sent.value);
      else if (sent.code !== "unknown") setFound(null);
      else timer = setTimeout(() => setTries((count) => count + 1), ASK_AGAIN_MS);
    }, () => undefined);
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [kind, id, accountId, check, tries, recheck]);

  if (problem && stops(problem)) return <StoppedChat refused={problem} outbox={outbox} page={{ ...around, onClickCapture: settledPress }} />;
  const noWay = problem === null ? undefined : kind === "page" ? NO_PAGE[problem.code] : problem.code === "INBOX_NOT_FOUND" ? "You can’t write to this person. They may have left, or they don’t show you their page." : undefined;
  if (noWay !== undefined) {
    return (
      <div {...around} className={styles.chat} onClickCapture={settledPress}>
        {/* The same list as below, so nothing in it is said again. */}
        <OutgoingList key="outgoing" {...outgoing} canSend={false} canWrite={false} />
        <p data-heading tabIndex={-1} className="text-control focus-ring">{noWay}</p>
        <Link href="/pilot/inbox" className={`${SECONDARY_LINK} justify-self-start`}>Open your inbox</Link>
      </div>
    );
  }
  if (found === null) {
    return (
      <div {...around} className={styles.chat}>
        {problem ? (
          <div className="grid justify-items-start gap-sm">
            <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}</p>
            {unsent ? <KeptHere /> : null}
            <PressButton onClick={() => setTries((count) => count + 1)}>Try again</PressButton>
          </div>
        ) : <p role="status" className="text-control text-ink-soft">Loading…</p>}
      </div>
    );
  }
  const { from, other, message } = found;
  const name = nameOf(other);
  return (
    <div {...around} className={styles.chat} onClickCapture={settledPress}>
      <h2 data-heading tabIndex={-1} className={`${styles.name} focus-ring`}>{other.state === "page" ? <Link href={pageHref(other.pageId)} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi></Link> : other.state === "member" ? <Link href={`/pilot/people?id=${id}`} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi> <span className={styles.handle}>@{other.handle}</span></Link> : name}</h2>
      <OutgoingList key="outgoing" {...outgoing} canSend={message !== "wait"} canWrite={message !== "wait"} takesPhotos={message === "at_once"} />
      {/* The chat begins with one message, and the page goes there as soon as it has arrived. */}
      {outbox.entries.length > 0 ? null : message === "wait" ? <p className="text-control">They haven’t answered your first message yet.</p>
        : <Composer mode={kind === "page" ? "to_page" : message} name={name} accountId={accountId} to={kind === "page" ? { kind, pageId: id, from } : { kind, memberId: id, from }} draft={outbox.draft} write={outbox.write} wine={outbox.wine ?? null} choose={outbox.choose} post={outbox.post} />}
    </div>
  );
}
