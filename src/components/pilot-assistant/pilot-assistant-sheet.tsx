"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp, ChevronRight, ClipboardCheck, GlassWater, Plus, RotateCcw, Sparkles, Wine, X } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import type { AssistantEntityContext, AssistantScope } from "./assistant-api";
import { AssistantThreadItem } from "./assistant-thread-item";
import { useAssistantConversation } from "./use-assistant-conversation";
import styles from "./pilot-assistant.module.css";

const STARTER_PROMPTS = [
  { prompt: "What's in stock here?", title: "What's in stock here?", chip: "In stock", subtitle: "Every wine, how many bottles, and where they are", icon: Wine },
  { prompt: "Which bottles are open?", title: "Which bottles are open?", chip: "Open bottles", subtitle: "Open bottles and how much is left in each", icon: GlassWater },
  { prompt: "Why are we short?", title: "Why are we short?", chip: "Why are we short?", subtitle: "Where the last count and the records don’t agree", icon: ClipboardCheck },
] as const;

export type PilotAssistantSheetProps = {
  scope: AssistantScope;
  route: string;
  selectedEntity?: AssistantEntityContext | null;
  onProposalChanged?: () => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** False while the panel around this sheet is hidden, when nothing can be scrolled into place. */
  visible?: boolean;
};

function formatRouteLabel(route: string): string {
  const segment = route.split(/[?#]/, 1)[0]?.split("/").filter(Boolean).at(-1);
  if (!segment || segment === "pilot") return "Terroir";
  return segment.replace(/[-_]+/g, " ").replace(/^\w/, (ch) => ch.toUpperCase());
}

export function PilotAssistantSheet({
  scope, route, selectedEntity = null, onProposalChanged, open, defaultOpen = true, onOpenChange, visible = true,
}: PilotAssistantSheetProps) {
  const headingId = useId();
  const inputId = useId();
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open ?? internalOpen;

  const handleProposalChanged = useCallback(() => {
    emitProposalChanged({ businessId: scope.businessId, venueId: scope.venueId });
    onProposalChanged?.();
  }, [scope.businessId, scope.venueId, onProposalChanged]);

  const state = useAssistantConversation({ scope, route, selectedEntity, onProposalChanged: handleProposalChanged });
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

  // A new turn opens at its question, so a long answer is read from its first line. Reading back is never interrupted.
  const threadRef = useRef<HTMLDivElement>(null);
  const latestTurn = state.entries.at(-1)?.id, openedTurn = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const thread = threadRef.current, turn = thread?.querySelector("[data-turn]:last-child");
    if (!visible || !isOpen || openedTurn.current === latestTurn) return;
    openedTurn.current = latestTurn;
    if (thread && turn && latestTurn) thread.scrollTop += turn.getBoundingClientRect().top - thread.getBoundingClientRect().top - 12;
  }, [latestTurn, visible, isOpen]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    state.sendText(state.draft);
  }

  if (!isOpen) {
    return (
      <div className={styles.launcherWrap}>
        <button type="button" className={styles.launcherBtn} onClick={() => setSheetOpen(true)} aria-label="Open Ask Terroir">
          <Sparkles className={styles.icon} aria-hidden="true" />
          <span>Ask Terroir</span>
        </button>
      </div>
    );
  }

  const venueLabel = scope.venueName?.trim() || scope.venueId;
  const entityLabel = selectedEntity ? `${selectedEntity.kind}: ${selectedEntity.label?.trim() || selectedEntity.id}` : null;
  const isEmpty = state.entries.length === 0;

  return (
    <section
      className={styles.sheet}
      aria-labelledby={headingId}
      data-scope-venue={scope.venueId}
    >
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.statusPill}>
            <span className={styles.orbMini} aria-hidden="true" />
            <h2 id={headingId} className={styles.title}>Ask Terroir</h2>
          </div>

          <div className={styles.headerActions}>
            <button type="button" className={styles.iconButton} onClick={() => void state.reload()} disabled={!state.conversationId || locked} aria-label="Reload chat" title="Reload chat">
              <RotateCcw className={styles.icon} aria-hidden="true" />
            </button>
            <button type="button" className={styles.newThreadBtn} onClick={() => void state.forget()} disabled={(!state.conversationId && isEmpty) || locked} aria-label="New chat" title="Clear this chat and start a new one">
              <Plus className={styles.icon} aria-hidden="true" />
              <span>New chat</span>
            </button>
            {onOpenChange ? (
              <button type="button" className={styles.iconButton} onClick={() => setSheetOpen(false)} aria-label="Close Ask Terroir">
                <X className={styles.icon} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        <div className={styles.contextRow}>
          <span className={styles.venueBadge} data-testid="assistant-venue-badge">{venueLabel}</span>
          <span className={styles.contextChip} data-testid="assistant-context-badge">
            {formatRouteLabel(route)}{entityLabel ? ` · ${entityLabel}` : ""}
          </span>
        </div>
      </header>

      {state.alert ? (
        <div className={styles.alertBanner} role="alert" data-alert-kind={state.alert.kind}>
          <p className={styles.alertText}>{state.alert.message}</p>
          <div className={styles.alertActions}>
            {state.canRetry ? (
              <PressButton tone="secondary" className={styles.glassActionBtn} onClick={state.retry} disabled={locked}>
                Retry
              </PressButton>
            ) : null}
            {state.alert.kind === "conflict" && state.conversationId ? (
              <PressButton tone="secondary" className={styles.glassActionBtn} onClick={() => void state.reload()} disabled={locked}>
                Reload
              </PressButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <div ref={threadRef} className={styles.threadWrap} role="log" aria-live="polite" aria-label="Ask Terroir conversation">
        {isEmpty ? (
          <div className={styles.heroWrap}>
            <div className={styles.orbBadge} aria-hidden="true">
              <Sparkles className={styles.orbIcon} strokeWidth={1.9} />
            </div>
            <div className={styles.heroCopy}>
              <h3 className={styles.heroTitle}>What&apos;s on your mind in the cellar?</h3>
              <p className={styles.emptyState}>
                Ask what’s in stock or what’s open at <strong>{venueLabel}</strong>, or tell me what you counted or received. Stock only changes when you confirm.
              </p>
            </div>
            <div className={styles.starterGrid} role="group" aria-label="Quick starter questions">
              {STARTER_PROMPTS.map(({ prompt, title, subtitle, icon: Icon }) => (
                <button
                  key={prompt}
                  type="button"
                  className={styles.starterCard}
                  aria-label={title}
                  disabled={locked}
                  onClick={() => state.sendText(prompt)}
                >
                  <span className={styles.starterIconBox} aria-hidden="true">
                    <Icon className={styles.icon} />
                  </span>
                  <span className={styles.starterBody}>
                    <span className={styles.starterTitle}>{title}</span>
                    <span className={styles.starterSubtitle}>{subtitle}</span>
                  </span>
                  <ChevronRight className={styles.starterArrow} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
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

      {!isEmpty ? (
        <div className={styles.quickStrip} role="group" aria-label="Quick starter questions">
          {STARTER_PROMPTS.map(({ prompt, chip }) => (
            <button
              key={prompt}
              type="button"
              className={styles.quickChip}
              disabled={locked}
              onClick={() => state.sendText(prompt)}
            >
              {chip}
            </button>
          ))}
        </div>
      ) : null}

      <div className={styles.composerDock}>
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
            readOnly={locked}
          />
          <button
            type="submit"
            className={styles.sendButton}
            aria-label="Ask"
            aria-busy={state.busy || undefined}
            disabled={state.draft.trim().length === 0 || locked}
          >
            <ArrowUp size={18} strokeWidth={2.25} aria-hidden="true" />
          </button>
        </form>
      </div>
    </section>
  );
}
