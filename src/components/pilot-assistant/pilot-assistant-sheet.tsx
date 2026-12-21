"use client";

import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { RotateCcw, Sparkles, Trash2, X } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import type { AssistantEntityContext, AssistantScope } from "./assistant-api";
import { AssistantThreadItem } from "./assistant-thread-item";
import { useAssistantConversation } from "./use-assistant-conversation";
import styles from "./pilot-assistant.module.css";

const STARTER_CHIPS = [
  "What's in stock here?",
  "Count bottles",
  "Check low stock",
] as const;

export type PilotAssistantSheetProps = {
  scope: AssistantScope;
  route: string;
  selectedEntity?: AssistantEntityContext | null;
  onProposalChanged?: () => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

function formatRouteLabel(route: string): string {
  const segment = route.split(/[?#]/, 1)[0]?.split("/").filter(Boolean).at(-1);
  if (!segment) return "Pilot";
  return segment.replace(/[-_]+/g, " ").replace(/^\w/, (ch) => ch.toUpperCase());
}

export function PilotAssistantSheet({
  scope, route, selectedEntity = null, onProposalChanged, open, defaultOpen = true, onOpenChange,
}: PilotAssistantSheetProps) {
  const headingId = useId();
  const inputId = useId();
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open ?? internalOpen;

  const handleProposalChanged = useCallback(() => {
    emitProposalChanged({ businessId: scope.businessId, venueId: scope.venueId });
    onProposalChanged?.();
  }, [scope.businessId, scope.venueId, onProposalChanged]);

  const state = useAssistantConversation({
    scope,
    route,
    selectedEntity,
    onProposalChanged: handleProposalChanged,
  });
  const locked = state.busy || state.reloading || state.forgetting;

  function setSheetOpen(next: boolean) {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  }

  useEffect(() => {
    if (!isOpen || !onOpenChange) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (open === undefined) setInternalOpen(false);
        onOpenChange?.(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, open, onOpenChange]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    state.sendText(state.draft);
  }

  if (!isOpen) {
    return (
      <div className={styles.launcherWrap}>
        <PressButton tone="primary" onClick={() => setSheetOpen(true)} aria-label="Open Ask Terroir">
          <Sparkles className={styles.icon} aria-hidden="true" />
          <span>Ask Terroir</span>
        </PressButton>
      </div>
    );
  }

  const venueLabel = scope.venueName?.trim() || scope.venueId;
  const entityLabel = selectedEntity ? `${selectedEntity.kind}: ${selectedEntity.label?.trim() || selectedEntity.id}` : null;

  return (
    <section
      className={styles.sheet}
      aria-labelledby={headingId}
      data-scope-venue={scope.venueId}
    >
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.titleBlock}>
            <h2 id={headingId} className={styles.title}>Ask Terroir</h2>
            <div className={styles.contextRow}>
              <span className={styles.venueBadge} data-testid="assistant-venue-badge">{venueLabel}</span>
              <span className={styles.contextChip} data-testid="assistant-context-badge">
                {formatRouteLabel(route)}{entityLabel ? ` · ${entityLabel}` : ""}
              </span>
            </div>
          </div>

          <div className={styles.headerActions}>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => void state.reload()}
              disabled={!state.conversationId || locked}
              aria-label="Reload conversation"
              title="Reload conversation"
            >
              <RotateCcw className={styles.icon} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => void state.forget()}
              disabled={(!state.conversationId && state.entries.length === 0) || locked}
              aria-label="New thread"
              title="Forget and start a new thread"
            >
              <Trash2 className={styles.icon} aria-hidden="true" />
            </button>
            {onOpenChange ? (
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => setSheetOpen(false)}
                aria-label="Close Ask Terroir"
              >
                <X className={styles.icon} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <div className={styles.starters} role="group" aria-label="Quick starter questions">
        {STARTER_CHIPS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className={styles.starterChip}
            disabled={locked}
            onClick={() => state.sendText(prompt)}
          >
            {prompt}
          </button>
        ))}
      </div>

      {state.alert ? (
        <div className={styles.alertBanner} role="alert" data-alert-kind={state.alert.kind}>
          <p className={styles.alertText}>{state.alert.message}</p>
          <div className={styles.alertActions}>
            {state.canRetry ? (
              <PressButton tone="secondary" onClick={state.retry} disabled={locked}>
                Retry
              </PressButton>
            ) : null}
            {state.alert.kind === "conflict" && state.conversationId ? (
              <PressButton tone="secondary" onClick={() => void state.reload()} disabled={locked}>
                Reload
              </PressButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className={styles.threadWrap} role="log" aria-live="polite" aria-label="Ask Terroir conversation">
        {state.entries.length === 0 ? (
          <p className={styles.emptyState}>
            Ask about stock on hand, open bottles, or propose a count for <strong>{venueLabel}</strong>. Nothing changes stock until you confirm.
          </p>
        ) : (
          <ol className={styles.threadList}>
            {state.entries.map((entry) => (
              <AssistantThreadItem
                key={entry.id}
                entry={entry}
                scope={scope}
                onProposalUpdated={state.updateProposal}
              />
            ))}
          </ol>
        )}
      </div>

      <form className={styles.composer} onSubmit={handleSubmit}>
        <label htmlFor={inputId} className={styles.srOnly}>Ask Terroir a question</label>
        <input
          id={inputId}
          type="text"
          className={styles.composerInput}
          value={state.draft}
          maxLength={4000}
          placeholder={`Ask about ${venueLabel}…`}
          onChange={(event) => state.setDraft(event.target.value)}
          disabled={locked}
        />
        <PressButton type="submit" tone="primary" busy={state.busy} disabled={state.draft.trim().length === 0 || locked}>
          Ask
        </PressButton>
      </form>
    </section>
  );
}
