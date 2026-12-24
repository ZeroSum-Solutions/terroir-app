"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useState, type MouseEvent } from "react";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import styles from "./pilot-assistant.module.css";

/** What this sheet holds that nothing else keeps, most important first. */
export type Hold = "unsent" | "unanswered" | "deciding" | "note";

export const HOLD_WORDS: Record<Hold, string> = {
  unsent: "You typed a question that isn’t sent, and leaving could lose it.",
  unanswered: "Your last question hasn’t been answered, and leaving could lose it.",
  deciding: "Your decision is still being saved, and leaving could hide how it ended.",
  note: "You typed a note that isn’t sent, and leaving could lose it.",
};

/** How the panel around the sheet takes part: it knows which places would close the sheet for good, and it can show itself. */
export type SheetLeaving = { loses: (destination: string) => boolean; show: () => void };

/** The page behind can go somewhere that closes the sheet for good. The first try stops here, says what would be lost and offers to go anyway. */
export function LeaveGuard({ hold, leaving, shown, onLeave }: { hold: Hold | null; leaving?: SheetLeaving; shown: boolean; onLeave: () => void }) {
  const [held, setHeld] = useState<{ destination: string; refused: boolean } | null>(null);
  // Said about that try only: it isn't there when the sheet is opened again, or once nothing would be lost.
  if (held && (!shown || !hold)) setHeld(null);

  const asked = useEffectEvent((event: Event) => {
    if (!hold || !leaving || event.defaultPrevented || !(event instanceof CustomEvent)) return;
    const { destination, asked: already } = event.detail as { destination: string; asked?: boolean };
    if (already || !leaving.loses(destination)) return;
    event.preventDefault();
    setHeld({ destination, refused: false });
    leaving.show();
  });
  useEffect(() => {
    const listen = (event: Event) => asked(event);
    window.addEventListener("terroir:workspace-navigation", listen);
    return () => window.removeEventListener("terroir:workspace-navigation", listen);
  }, []);

  if (!held || !hold) return null;
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (requestWorkspaceNavigation(held.destination, { asked: true })) onLeave();
    else { event.preventDefault(); setHeld({ ...held, refused: true }); }
  };
  return (
    <div className={styles.stayed}>
      <p role="alert">{held.refused ? "The page behind isn’t finished. Close Ask to see it." : HOLD_WORDS[hold]}</p>
      {held.refused ? null : <Link href={held.destination} className={styles.handOff} onClick={follow}>Leave anyway</Link>}
    </div>
  );
}
