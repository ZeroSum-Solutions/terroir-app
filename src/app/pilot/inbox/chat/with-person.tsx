"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { InboxRead } from "@/domains/pilot/inbox/port";

import { readInbox, type Refused } from "../inbox-api";
import inbox from "../inbox.module.css";
import { chatHref, nameOf } from "../inbox-words";
import { stops, Stopped } from "../stopped";
import { useRecheckOnce } from "../use-inbox-list";
import { Composer } from "./composer";
import styles from "./chat.module.css";
import { isUnsent } from "./outbox";
import { OutgoingList } from "./outgoing-list";
import { useKeptFromLoss, useOutbox } from "./use-outbox";

/** A first message to a person. When there is a chat with them already, this is the way to it. */
export function WithPerson({ memberId, accountId, check }: { memberId: string; accountId: string; check: unknown }) {
  const [found, setFound] = useState<InboxRead<"with"> | null>(null);
  const [problem, setProblem] = useState<Refused | null>(null);
  const [tries, setTries] = useState(0);
  const router = useRouter();
  const recheck = useRecheckOnce();
  const [chatId, setChatId] = useState<string | null>(null);
  const outbox = useOutbox(accountId, `with=${memberId}`, (sent) => (sent ? setChatId(sent.chatId) : setTries((count) => count + 1)));
  const { moveTo } = outbox;
  useKeptFromLoss(isUnsent(outbox) && (found !== null || problem?.code === "INBOX_NOT_FOUND"));
  // What was typed here, or not sent, goes along.
  useEffect(() => {
    if (chatId === null) return;
    moveTo(`id=${chatId}`);
    router.replace(chatHref(chatId));
  }, [chatId, moveTo, router]);

  useEffect(() => {
    const stop = new AbortController();
    void readInbox({ view: "with", id: memberId }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      recheck(sent.ok ? null : sent.code);
      if (sent.ok && sent.value.chatId !== null) return setChatId(sent.value.chatId);
      setProblem(sent.ok ? null : sent);
      if (sent.ok) setFound(sent.value);
      else if (sent.code !== "unknown") setFound(null);
    }, () => undefined);
    return () => stop.abort();
  }, [memberId, accountId, check, tries, recheck]);

  if (problem && stops(problem)) return <Stopped refused={problem} />;
  if (problem?.code === "INBOX_NOT_FOUND") {
    return (
      <div className={styles.chat}>
        <OutgoingList {...outbox} canSend={false} canWrite={false} />
        <p className="text-control">You can’t write to this person. They may have left, or they don’t show you their page.</p>
        <Link href="/pilot/inbox" className={`${SECONDARY_LINK} justify-self-start`}>Open your inbox</Link>
      </div>
    );
  }
  if (found === null) {
    return problem ? (
      <div className="grid justify-items-start gap-sm">
        <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}</p>
        <PressButton onClick={() => setTries((count) => count + 1)}>Try again</PressButton>
      </div>
    ) : <p role="status" className="text-control text-ink-soft">Loading…</p>;
  }
  const { other, message } = found;
  const name = nameOf(other);
  return (
    <div className={styles.chat}>
      <h2 className={styles.name}>{other.state === "member" ? <Link href={`/pilot/people?id=${memberId}`} prefetch={false} className={`${styles.person} focus-ring`}><bdi>{name}</bdi> <span className={styles.handle}>@{other.handle}</span></Link> : name}</h2>
      <OutgoingList {...outbox} canSend={message !== "wait"} canWrite={message !== "wait"} takesPhotos={message === "at_once"} />
      {/* The chat begins with one message, and the page goes there as soon as it has arrived. */}
      {outbox.entries.length > 0 ? null : message === "wait" ? <p className="text-control">They haven’t answered your first message yet.</p>
        : <Composer mode={message} name={name} accountId={accountId} to={{ kind: "member", memberId }} draft={outbox.draft} write={outbox.write} post={outbox.post} />}
    </div>
  );
}
