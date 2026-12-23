"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { EarlierTurns as State } from "./use-earlier-turns";
import shared from "./pilot-assistant.module.css";
import styles from "./past-chats.module.css";

/** Says that a long chat isn't shown from its start, and offers the part before. Needs a key for each chat. */
export function EarlierTurns({ missing, loading, failed, show }: State) {
  const [asked, setAsked] = useState(false);
  const startRef = useRef<HTMLParagraphElement>(null);
  // The button is gone with the last of them, so its focus goes to what took its place.
  const atStart = asked && missing < 1;
  useEffect(() => { if (atStart) startRef.current?.focus(); }, [atStart]);

  if (atStart) return <p ref={startRef} tabIndex={-1} className={`${styles.earlier} ${styles.note}`}>This is the start of the chat.</p>;
  if (missing < 1) return null;
  const count = missing === 1 ? "1 earlier question isn’t shown." : `${missing} earlier questions aren’t shown.`;
  return (
    <div className={styles.earlier}>
      <p className={styles.note} role={failed ? "alert" : undefined}>{failed ? `The earlier questions couldn’t be loaded. ${count}` : count}</p>
      <PressButton tone="secondary" className={shared.glassActionBtn} busy={loading} disabled={loading} onClick={() => { setAsked(true); show(); }}>
        Show earlier questions
      </PressButton>
    </div>
  );
}
