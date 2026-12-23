"use client";

import Link from "next/link";
import { useState, type MouseEvent } from "react";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import styles from "./pilot-assistant.module.css";

type Props = {
  href: string;
  /** The screen it opens, as people call it. */
  screen: string;
  children: string;
  className: string;
  /** Leaving could lose a question, so the first click only says so and offers to go anyway. */
  hold: "unsent" | "unanswered" | null;
  /** False while the sheet is out of sight. What was said about one try isn't shown again later. */
  shown?: boolean;
  onLeave?: () => void;
};

/** A link out of the sheet. It never loses a question unasked, and it says so when the page behind refuses to be left. */
export function LeaveLink({ href, screen, children, className, hold, shown = true, onLeave }: Props) {
  const [stayed, setStayed] = useState<"question" | "page" | null>(null);
  if (stayed && (!shown || (stayed === "question" && !hold))) setStayed(null);

  const follow = (anyway: boolean) => (event: MouseEvent<HTMLAnchorElement>) => {
    // A click that opens a new tab leaves nothing.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (hold && !anyway) {
      event.preventDefault();
      setStayed("question");
    } else if (requestWorkspaceNavigation(href)) {
      setStayed(null);
      onLeave?.();
    } else {
      event.preventDefault();
      setStayed("page");
    }
  };

  return (
    <div>
      <Link href={href} className={className} onClick={follow(false)}>{children}</Link>
      {stayed ? (
        <div className={styles.stayed}>
          <p role="alert">{stayed === "question"
            ? hold === "unsent" ? "You typed a question that isn’t sent, and leaving could lose it." : "Your last question hasn’t been answered, and leaving could lose it."
            : `${screen} didn’t open because the page behind isn’t finished. Close Ask to see it.`}</p>
          {stayed === "question" ? <Link href={href} className={styles.handOff} onClick={follow(true)}>Go to {screen} anyway</Link> : null}
        </div>
      ) : null}
    </div>
  );
}
