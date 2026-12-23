import { useState, type MouseEventHandler } from "react";
import { X } from "lucide-react";

import { entityWords } from "@/lib/pilot/assistant-entity";
import type { AssistantEntityContext } from "./assistant-api";
import type { TurnAttempt } from "./turn-attempt";
import styles from "./pilot-assistant.module.css";

type OnScreen = { route: string; entity: AssistantEntityContext | null };

function pageLabel(route: string): string {
  const segment = route.split(/[?#]/, 1)[0]?.split("/").filter(Boolean).at(-1);
  if (!segment || segment === "pilot") return "Terroir";
  return segment.replace(/[-_]+/g, " ").replace(/^\w/, (ch) => ch.toUpperCase());
}

const aboutWords = ({ route, entity }: OnScreen) =>
  (entity ? `${pageLabel(route)} · ${entityWords(entity)}` : `the ${pageLabel(route)} page only`);

/** What a question is asked about: the page, and what is chosen on it by name. A change is said aloud, since it can come from the page or an answer. */
export function ContextChip({ route, entity, onDrop }: OnScreen & { onDrop?: MouseEventHandler<HTMLButtonElement> }) {
  const about = aboutWords({ route, entity }), page = pageLabel(route);
  const [said, setSaid] = useState({ about, changed: false });
  if (said.about !== about) setSaid({ about, changed: true });
  const words = entity ? entityWords(entity) : null;
  return (
    <>
      <span className={words ? styles.contextChoice : undefined}>
        <span className={styles.contextChip} data-testid="assistant-context-badge">{words ? `${page} · ${words}` : page}</span>
        {words && onDrop ? (
          <button type="button" className={styles.iconButton} onClick={onDrop} aria-label={`Remove from question: ${words}`} title="Ask without this">
            <X className={styles.icon} aria-hidden="true" />
          </button>
        ) : null}
      </span>
      <span className={styles.srOnly} aria-live="polite" data-context-change="">{said.changed ? `Your next question is about ${about}.` : ""}</span>
    </>
  );
}

/** What a question sent again is about, in words, or null when that is what the chip names. */
export function resendAbout(attempt: TurnAttempt | null, onScreen: OnScreen): string | null {
  if (!attempt) return null;
  const asked = { route: attempt.screen.route, entity: attempt.about };
  const same = pageLabel(asked.route) === pageLabel(onScreen.route) && asked.entity?.kind === onScreen.entity?.kind && asked.entity?.id === onScreen.entity?.id;
  return same ? null : aboutWords(asked);
}

/** Says it beside the button that sends the question again. */
export function ResendContext({ attempt, onScreen, id, className, children }: {
  attempt: TurnAttempt | null; onScreen: OnScreen; id?: string; className?: string; children: (about: string) => string;
}) {
  const about = resendAbout(attempt, onScreen);
  return about === null ? null : <p id={id} className={className} data-resend-context="">{children(about)}</p>;
}
