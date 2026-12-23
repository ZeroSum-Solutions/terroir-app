"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ArrowUp, ChevronRight, ClipboardCheck, GlassWater, History, Plus, RotateCcw, Sparkles, Square, Wine, X } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import type { AssistantEntityContext, AssistantScope } from "./assistant-api";
import { AssistantThreadItem } from "./assistant-thread-item";
import { AssistantPendingItem } from "./assistant-pending-item";
import { PastChats } from "./past-chats";
import { useAssistantConversation } from "./use-assistant-conversation";
import { usePastChats } from "./use-past-chats";
import past from "./past-chats.module.css";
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
  const { locked, pending } = state;
  const chats = usePastChats(scope, isOpen && visible);
  const [pastOpen, setPastOpen] = useState(false);
  // Where New chat was chosen: the last chat is offered only until then.
  const [startedAfreshIn, setStartedAfreshIn] = useState<string | null>(null);
  const pastButtonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The list is read each time it is opened, so it never waits behind a closed panel or in another venue.
  const [listVenue, setListVenue] = useState(scope.venueId);
  if ((pastOpen && !visible) || listVenue !== scope.venueId) {
    setPastOpen(false);
    setListVenue(scope.venueId);
  }

  function openPast() {
    setPastOpen(true);
    chats.load();
  }

  function closePast() {
    setPastOpen(false);
    pastButtonRef.current?.focus();
  }

  function openChat(id: string) {
    if (pastOpen) closePast();
    void state.reload(id);
  }

  async function forgetChat(id: string) {
    const wrong = await chats.forget(id);
    if (wrong === null) state.chatForgotten(id);
    return wrong;
  }

  function startNewChat() {
    setPastOpen(false);
    setStartedAfreshIn(scope.venueId);
    state.newChat();
  }

  useEffect(() => {
    const onSessionChanged = () => setPastOpen(false);
    window.addEventListener("terroir:session-changed", onSessionChanged);
    return () => window.removeEventListener("terroir:session-changed", onSessionChanged);
  }, []);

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

  // A turn opens at its question when it is asked and again when it is answered, since only then is there room below it.
  // Reading back is never interrupted: once the person scrolls away while waiting, the answer leaves them where they are.
  const threadRef = useRef<HTMLDivElement>(null);
  const latestTurn = pending ? "pending" : state.entries.at(-1)?.id, openedTurn = useRef<string | undefined>(undefined);
  const placedAt = useRef(0), threadShown = visible && isOpen && !pastOpen;
  useLayoutEffect(() => {
    const thread = threadRef.current, turn = thread?.querySelector("[data-turn]:last-child");
    if (!threadShown || openedTurn.current === latestTurn) return;
    const readingBack = openedTurn.current === "pending" && thread?.scrollTop !== placedAt.current;
    openedTurn.current = latestTurn;
    if (!thread || !turn || !latestTurn || readingBack) return;
    thread.scrollTop += turn.getBoundingClientRect().top - thread.getBoundingClientRect().top - 12;
    placedAt.current = thread.scrollTop;
  }, [latestTurn, threadShown]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    state.sendText(state.draft);
  }

  /** The button turns back into Ask as the turn settles, so its own click must not submit, and a double click on Ask must not stop. */
  function handleStop(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (event.detail > 1) return;
    state.stop();
    // From the keyboard, focus moves on before the button is disabled. A tap doesn't open the phone's keyboard.
    if (event.detail === 0) inputRef.current?.focus();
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
  const isEmpty = state.entries.length === 0 && !pending;
  const lastChat = isEmpty && !state.conversationId && startedAfreshIn !== scope.venueId ? chats.chats[0] : undefined;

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

          <div className={`${styles.headerActions} ${past.actions}`}>
            <button ref={pastButtonRef} type="button" className={styles.iconButton} onClick={() => (pastOpen ? closePast() : openPast())} aria-expanded={pastOpen} aria-label="Past chats" title="Past chats">
              <History className={styles.icon} aria-hidden="true" />
            </button>
            <button type="button" className={styles.iconButton} onClick={() => void state.reload()} disabled={!state.conversationId || locked} aria-label="Reload chat" title="Reload chat">
              <RotateCcw className={styles.icon} aria-hidden="true" />
            </button>
            <button type="button" className={styles.newThreadBtn} onClick={startNewChat} disabled={(!state.conversationId && isEmpty) || locked} aria-label="New chat" title="Start a new chat. This one stays in Past chats.">
              <Plus className={styles.icon} aria-hidden="true" />
              <span className={past.newChatLabel}>New chat</span>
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
      {state.notice && !pastOpen ? (
        <div className={past.notice} role="status">
          <p className={past.note}>{state.notice.message}</p>
          {state.notice.canReload ? (
            <PressButton tone="secondary" className={styles.glassActionBtn} onClick={() => void state.reload()} disabled={locked}>
              Reload
            </PressButton>
          ) : null}
        </div>
      ) : null}
      {pastOpen ? (
        <PastChats status={chats.status} chats={chats.chats} message={chats.message} venueLabel={venueLabel} openId={state.conversationId}
          locked={locked} onOpen={openChat} onForget={forgetChat} onRetry={chats.load} onClose={closePast} />
      ) : null}

      <div className={past.threadPane} hidden={pastOpen}>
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
              {lastChat ? (
                <button type="button" className={styles.starterCard} disabled={locked} onClick={() => openChat(lastChat.id)}>
                  <span className={styles.starterIconBox} aria-hidden="true">
                    <History className={styles.icon} />
                  </span>
                  <span className={styles.starterBody}>
                    <span className={styles.starterTitle}>Continue last chat</span>
                    <span className={styles.starterSubtitle}>{lastChat.firstQuestion}</span>
                  </span>
                  <ChevronRight className={styles.starterArrow} aria-hidden="true" />
                </button>
              ) : null}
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
            {pending ? <AssistantPendingItem question={pending} stopping={state.stopping} /> : null}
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
            ref={inputRef}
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
            type={state.busy ? "button" : "submit"}
            className={styles.sendButton}
            aria-label={state.busy ? "Stop" : "Ask"}
            title={state.busy ? "Stop" : undefined}
            onClick={state.busy ? handleStop : undefined}
            disabled={state.busy ? state.stopping : state.draft.trim().length === 0 || locked}
          >
            {state.busy
              ? <Square size={14} strokeWidth={2.25} fill="currentColor" aria-hidden="true" />
              : <ArrowUp size={18} strokeWidth={2.25} aria-hidden="true" />}
          </button>
        </form>
      </div>
      </div>
    </section>
  );
}
