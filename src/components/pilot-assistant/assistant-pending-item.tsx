"use client";

import { BrandMark } from "@/components/terroir-ui/brand/brand-mark";
import type { PendingQuestion } from "./use-assistant-conversation";
import styles from "./pilot-assistant.module.css";

/** The question as soon as it is asked, with what is happening to it. */
export function AssistantPendingItem({ question, stopping }: { question: PendingQuestion; stopping: boolean }) {
  return (
    <li className={styles.turnGroup} data-turn={question.turn} data-pending="true">
      <div className={styles.personBubble} data-bubble="user" aria-label="You asked">
        <span className={styles.turnRole}>You</span>
        <p className={styles.bubbleText}>{question.personText}</p>
      </div>
      <div className={`${styles.assistantBubble} ${styles.pendingBubble}`}>
        <BrandMark state={stopping ? "still" : "think"} />
        <p className={styles.bubbleText} role="status">{stopping ? "Stopping…" : "Looking that up…"}</p>
      </div>
    </li>
  );
}
