"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ArrowUp, ChevronRight, ClipboardCheck, GlassWater, History, Plus, RotateCcw, Sparkles, Square, Wine, X } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import type { AssistantEntityContext, AssistantScope, PastChat } from "./assistant-api";
import { AssistantThreadItem } from "./assistant-thread-item";
import { AssistantPendingItem } from "./assistant-pending-item";
import { ContextChip, ResendContext, resendAbout } from "./context-chip";
import { PastChats } from "./past-chats";
import { NOTICE_ACTIONS, type RemovedEntity } from "./turn-attempt";
import { useAssistantConversation } from "./use-assistant-conversation";
import { usePastChats } from "./use-past-chats";
import past from "./past-chats.module.css";
import styles from "./pilot-assistant.module.css";

const STARTER_PROMPTS = [
  { prompt: "What's in stock here?", title: "What's in stock here?", chip: "In stock", subtitle: "Every wine, how many bottles, and where they are", icon: Wine },
  { prompt: "Which bottles are open?", title: "Which bottles are open?", chip: "Open bottles", subtitle: "Open bottles and how much is left in all, by wine and place", icon: GlassWater },
  { prompt: "Why are we short?", title: "Why are we short?", chip: "Why are we short?", subtitle: "Where the last count and the records don’t agree", icon: ClipboardCheck },
] as const;

export type PilotAssistantSheetProps = {
  scope: AssistantScope;
  route: string;
  selectedEntity?: AssistantEntityContext | null;
  /** Offers a way to ask without what is chosen on screen. */
  onDropEntity?: () => void;
  /** What was dropped, until a question asked without it is answered: `onDropUsed` then gives the same object back. */
  dropped?: RemovedEntity | null;
  onDropUsed?: (dropped: RemovedEntity) => void;
  onProposalChanged?: () => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** False while the panel around this sheet is hidden, when nothing can be scrolled into place. */
  visible?: boolean;
};

export function PilotAssistantSheet({
  scope, route, selectedEntity = null, onDropEntity, dropped = null, onDropUsed, onProposalChanged, open, defaultOpen = true, onOpenChange, visible = true,
}: PilotAssistantSheetProps) {
  const headingId = useId();
  const inputId = useId();
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open ?? internalOpen;

  const handleProposalChanged = useCallback(() => {
    emitProposalChanged({ businessId: scope.businessId, venueId: scope.venueId });
    onProposalChanged?.();
  }, [scope.businessId, scope.venueId, onProposalChanged]);

  const chats = usePastChats(scope, isOpen && visible);
  const state = useAssistantConversation({
    scope, route, selectedEntity, removed: dropped, onRemovalUsed: onDropUsed, onProposalChanged: handleProposalChanged, held: chats.forgetting !== null,
  });
  const onScreen = { route, entity: selectedEntity };
  const { locked, pending } = state;
  // A starter sends its own words, so it says for itself when they would go again as they were. The message box's note speaks for the same words.
  const inBox = state.resendOf(state.draft), boxNoteId = `${inputId}-resend`;
  const starters = STARTER_PROMPTS.map((starter, index) => {
    const again = state.resendOf(starter.prompt), own = again !== inBox;
    const noteId = resendAbout(again, onScreen) === null ? undefined : own ? `${boxNoteId}-${index}` : boxNoteId;
    return { ...starter, noteId, again: own ? again : null };
  });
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
    // Read in the list already, so it isn't said again beside the chat.
    chats.clearProblem();
    setPastOpen(false);
    pastButtonRef.current?.focus();
  }

  function openChat(chat: PastChat) {
    if (pastOpen) closePast();
    void state.reload(chat);
  }

  async function forgetChat(chat: PastChat) {
    const gone = await chats.forget(chat.id);
    if (gone) state.chatForgotten(chat);
    return gone;
  }

  function startNewChat() {
    setPastOpen(false);
    chats.clearProblem();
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

  function send(text: string) {
    chats.clearProblem();
    state.sendText(text);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(state.draft);
  }

  /** The button turns back into Ask as the turn settles, so its own click must not submit, and a double click on Ask must not stop. */
  function handleStop(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (event.detail > 1) return;
    state.stop();
    // From the keyboard, focus moves on before the button is disabled. A tap doesn't open the phone's keyboard.
    if (event.detail === 0) inputRef.current?.focus();
  }

  /** The button goes away with the chip's words, so a keyboard moves on to the message box. A tap doesn't open the phone's keyboard. */
  function dropEntity(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail === 0) (pastOpen ? pastButtonRef : inputRef).current?.focus();
    onDropEntity?.();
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
            <button type="button" className={styles.newThreadBtn} onClick={startNewChat} disabled={!state.canStartNew || locked} aria-label="New chat" title="Start a new chat. This one stays in Past chats.">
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
          <ContextChip route={route} entity={selectedEntity} onDrop={onDropEntity ? dropEntity : undefined} />
        </div>
      </header>

      {state.alert ? (
        <div className={styles.alertBanner} role="alert" data-alert-kind={state.alert.kind}>
          <p className={styles.alertText}>{state.alert.message}</p>
          <ResendContext attempt={state.resends.retry} onScreen={onScreen} className={styles.alertText}>{(about) => `Retry asks about ${about}.`}</ResendContext>
          <div className={styles.alertActions}>
            {state.canRetry ? (
              <PressButton tone="secondary" className={styles.glassActionBtn} onClick={state.retry} disabled={locked}>
                {state.retryOpensChat ? "Open that chat" : "Retry"}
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
          <ResendContext attempt={state.resends.overdue} onScreen={onScreen} className={past.note}>{(about) => `It was asked about ${about}.`}</ResendContext>
          {state.notice.action ? (
            <PressButton tone="secondary" className={styles.glassActionBtn} onClick={state.act} disabled={locked}>
              {NOTICE_ACTIONS[state.notice.action]}
            </PressButton>
          ) : null}
        </div>
      ) : null}
      {!pastOpen && (chats.forgetting || chats.problem) ? (
        <div className={past.notice} role={chats.problem ? "alert" : "status"}>
          <p className={past.note}>{!chats.problem ? "Forgetting that chat…" : chats.problem.unsure ? chats.problem.message : `That chat wasn’t forgotten. ${chats.problem.message}`}</p>
          {chats.problem ? (
            <PressButton tone="secondary" className={styles.glassActionBtn} onClick={openPast}>Past chats</PressButton>
          ) : null}
        </div>
      ) : null}
      {pastOpen ? (
        <PastChats status={chats.status} chats={chats.chats} message={chats.message} venueLabel={venueLabel} openId={state.conversationId}
          locked={locked} forgetting={chats.forgetting} problem={chats.problem}
          onOpen={openChat} onForget={forgetChat} onClearProblem={chats.clearProblem} onRetry={chats.load} onClose={closePast} />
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
                <button type="button" className={styles.starterCard} disabled={locked} onClick={() => openChat(lastChat)}>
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
              {starters.map(({ prompt, title, subtitle, icon: Icon, noteId }) => (
                <button
                  key={prompt}
                  type="button"
                  className={styles.starterCard}
                  aria-label={title}
                  aria-describedby={noteId}
                  disabled={locked}
                  onClick={() => send(prompt)}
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
                onLeave={() => onOpenChange?.(false)}
                asking={state.busy}
                unanswered={state.unanswered}
              />
            ))}
            {pending ? <AssistantPendingItem question={pending} stopping={state.stopping} /> : null}
          </ol>
        )}
      </div>

      {!isEmpty ? (
        <div className={styles.quickStrip} role="group" aria-label="Quick starter questions">
          {starters.map(({ prompt, chip, noteId }) => (
            <button
              key={prompt}
              type="button"
              className={styles.quickChip}
              aria-describedby={noteId}
              disabled={locked}
              onClick={() => send(prompt)}
            >
              {chip}
            </button>
          ))}
        </div>
      ) : null}

      <div className={styles.composerDock}>
        {starters.map(({ prompt, title, chip, noteId, again }) => (
          <ResendContext key={prompt} attempt={again} onScreen={onScreen} id={noteId} className={styles.resendNote}>
            {(about) => `We may already have “${isEmpty ? title : chip}”, so tapping it sends it as it was, about ${about}. Start a new chat to ask about what’s on screen now.`}
          </ResendContext>
        ))}
        <ResendContext attempt={inBox} onScreen={onScreen} id={boxNoteId} className={styles.resendNote}>
          {(about) => `We may already have this question, so Ask sends it as it was, about ${about}. Start a new chat to ask about what’s on screen now.`}
        </ResendContext>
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
