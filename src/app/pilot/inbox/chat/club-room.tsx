"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";

import { useSettledPress } from "../../safety/settled-press";
import { GONE_HREF } from "../gone-message";
import { ASK_AGAIN_MS, readInbox, stillRefused, type Refused } from "../inbox-api";
import inbox from "../inbox.module.css";
import { chatHref, clubHref } from "../inbox-words";
import { Stopped, stops } from "../stopped";
import { useRecheckOnce } from "../use-inbox-list";
import styles from "./chat.module.css";
import { useGoingOn } from "./use-going-on";

/** The way from a club to its room: a club's page knows the club, and the chat has an id of its own. */
export function ClubRoom({ clubId, accountId, check, onLed }: { clubId: string; accountId: string; check: unknown; /** The page goes to this chat. */ onLed: (chatId: string) => void }) {
  const [problem, setProblem] = useState<Refused | null>(null);
  const [tries, setTries] = useState(0);
  const router = useRouter();
  const recheck = useRecheckOnce();
  const { around } = useGoingOn();
  // The ways on come where "Try again" was.
  const settledPress = useSettledPress(problem?.words);
  useEffect(() => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    void readInbox({ view: "room", clubId }, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      recheck(sent.ok ? null : sent.code);
      if (sent.ok) {
        onLed(sent.value.room.chatId);
        return router.replace(chatHref(sent.value.room.chatId));
      }
      setProblem((said) => (stillRefused(said, sent) ? said : sent));
      if (sent.code === "unknown") timer = setTimeout(() => setTries((count) => count + 1), ASK_AGAIN_MS);
    }, () => undefined);
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [clubId, accountId, check, tries, recheck, router, onLed]);

  return (
    <div {...around} className={styles.chat} onClickCapture={settledPress}>
      {problem === null ? <p role="status" className="text-control text-ink-soft">Loading…</p> : stops(problem) ? <Stopped refused={problem} />
        : problem.code === "INBOX_NOT_FOUND" ? <NoRoom clubId={clubId} /> : (
          <div className="grid justify-items-start gap-sm">
            <p role="alert" className={`${inbox.problem} text-control`}>{problem.words}</p>
            <PressButton onClick={() => setTries((count) => count + 1)}>Try again</PressButton>
          </div>
        )}
    </div>
  );
}

/** The reader isn't in the club, or a moderator hides it. The server doesn't say which. */
function NoRoom({ clubId }: { clubId: string }) {
  return (
    <div className="grid justify-items-start gap-md">
      <p data-heading tabIndex={-1} className="text-control focus-ring">You can’t open this chat now. It is for the people who are in the club, or it isn’t there any more.</p>
      <div className={styles.ways}>
        <Link href={clubHref(clubId)} className={SECONDARY_LINK}>See the club</Link>
        <Link href="/pilot/inbox" className={SECONDARY_LINK}>Open your inbox</Link>
      </div>
      <Link href={GONE_HREF} prefetch={false} className={`${inbox.gone} focus-ring`}>Report a message that is gone</Link>
    </div>
  );
}
