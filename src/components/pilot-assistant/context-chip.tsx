import type { MouseEventHandler } from "react";
import { X } from "lucide-react";

import { entityWords } from "@/lib/pilot/assistant-entity";
import type { AssistantEntityContext } from "./assistant-api";
import styles from "./pilot-assistant.module.css";

/** What a question is asked about: the page, and what is chosen on it by name. */
export function ContextChip({ page, entity, onDrop }: {
  page: string; entity: AssistantEntityContext | null; onDrop?: MouseEventHandler<HTMLButtonElement>;
}) {
  if (!entity) return <span className={styles.contextChip} data-testid="assistant-context-badge">{page}</span>;
  const words = entityWords(entity);
  return (
    <span className={styles.contextChoice}>
      <span className={styles.contextChip} data-testid="assistant-context-badge" title={words}>{page} · {words}</span>
      {onDrop ? (
        <button type="button" className={styles.iconButton} onClick={onDrop} aria-label={`Remove from question: ${words}`} title="Ask without this">
          <X className={styles.icon} aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}
