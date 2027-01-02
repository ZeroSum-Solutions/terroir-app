import Link from "next/link";

import type { TeamChat } from "@/domains/pilot/inbox/port";

import { BlockButton } from "../../safety/block-button";
import { pageListHref } from "../inbox-words";
import { ChatHeading } from "./about-chat";
import styles from "./chat.module.css";

/**
 * Who wrote to the producer's page, and the way to what others wrote to it. A team can't leave a chat. Whoever blocks the person
 * loses it alone, and the others still have it. Nobody may have it any more once it is `gone`.
 */
export function AboutTeamChat({ chat: { other, as }, accountId, gone, onBlocked }: { chat: TeamChat; accountId: string; gone: boolean; onBlocked: () => void }) {
  return (
    <section aria-label="About this chat" className={styles.head}>
      <ChatHeading other={other} />
      <div className={styles.ways}>
        <Link href={pageListHref(as.pageId)} prefetch={false} className={`${styles.person} focus-ring`}><span>All messages to <bdi>{as.name}</bdi></span></Link>
        {other.state === "former" ? null : <BlockButton memberId={other.memberId} accountId={accountId} onBlocked={onBlocked} />}
      </div>
      <p className="text-control text-ink-soft">They don’t see who of you answers.{gone || other.state === "former" ? "" : " If you block or mute them, that is for you alone: anybody else who runs this page still has this chat."}</p>
    </section>
  );
}
