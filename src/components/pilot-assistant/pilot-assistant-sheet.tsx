"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowUp, History, Plus, RotateCcw, Sparkles, Square, X } from "lucide-react";
import { BrandMark } from "@/components/terroir-ui/brand/brand-mark";

import type { AssistantEntityContext, AssistantScope, PastChat } from "./assistant-api";
import { AssistantMessages } from "./assistant-messages";
import { AssistantThreadItem } from "./assistant-thread-item";
import { AssistantPendingItem } from "./assistant-pending-item";
import { ContextChip, ResendContext, resendAbout } from "./context-chip";
import { EarlierTurns } from "./earlier-turns";
import { LeaveGuard, type Hold, type SheetLeaving } from "./leave-guard";
import { LeaveLink } from "./leave-link";
import { PastChats } from "./past-chats";
import type { RemovedEntity } from "./turn-attempt";
import { useAssistantConversation } from "./use-assistant-conversation";
import { usePastChats } from "./use-past-chats";
import past from "./past-chats.module.css";
import styles from "./pilot-assistant.module.css";

const STARTER_PROMPTS = [
  { prompt: "What's in stock here?", title: "What's in stock here?", chip: "In stock" },
  { prompt: "Which bottles are open?", title: "Which bottles are open?", chip: "Open bottles" },
  { prompt: "Why are we short?", title: "Why are we short?", chip: "Why are we short?" },
] as const;

const AFRESH = " Start a new chat to ask about what’s on screen now.";

export type PilotAssistantSheetProps = {
  scope: AssistantScope;
  route: string;
  selectedEntity?: AssistantEntityContext | null;
  /** The venue's Service screen, when this person may use it. */
  serviceHref?: string;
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
  /** Which places would close this sheet for good, and how to show it before that happens. */
  leaving?: SheetLeaving;
};

export function PilotAssistantSheet({
  scope, route, serviceHref, selectedEntity = null, onDropEntity, dropped = null, onDropUsed, onProposalChanged, open, defaultOpen = true, onOpenChange, visible = true, leaving,
}: PilotAssistantSheetProps) {
  const headingId = useId();
  const inputId = useId();
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open ?? internalOpen;

  const chats = usePastChats(scope, isOpen && visible);
  const state = useAssistantConversation({
    scope, route, selectedEntity, removed: dropped, onRemovalUsed: onDropUsed, onProposalChanged, held: chats.forgetting !== null, shown: isOpen && visible,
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
  // What only a proposal's own card holds, by its entry.
  const [holding, setHolding] = useState<Readonly<Record<string, "deciding" | "note" | null>>>({});
  const held = Object.values(holding);
  const hold: Hold | null = state.unsent ? "unsent" : state.unanswered || state.busy ? "unanswered" : held.includes("deciding") ? "deciding" : held.includes("note") ? "note" : null;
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

  function startNewChat(event: MouseEvent) {
    // The message box may be behind Past chats, where it can't take focus, so it is shown first.
    flushSync(() => {
      setPastOpen(false);
      chats.clearProblem();
      setStartedAfreshIn(scope.venueId);
      state.newChat();
    });
    // The button leaves with the old chat. A tap must not bring up a phone's keyboard.
    if (event.detail === 0) inputRef.current?.focus();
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

  // The mark settles once for an answer that arrives in sight, never for a chat read back or a sheet opened again.
  const freshId = state.entries.findLast((entry) => entry.fresh)?.id ?? null, [settledId, setSettledId] = useState<string | null>(null);
  if (freshId !== settledId && !(visible && isOpen)) setSettledId(freshId);
  const settling = !pending && freshId !== null && freshId !== settledId && freshId === state.entries.at(-1)?.id;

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

  // Ask can't pour, open or close a bottle, so it leads to the screen that can.
  const handOff = serviceHref ? (
    <LeaveLink href={serviceHref} screen="Service" className={styles.handOff} hold={hold} shown={threadShown} onLeave={() => onOpenChange?.(false)}>
      Pour, open or close on Service
    </LeaveLink>
  ) : null;

  return (
    <section
      className={styles.sheet}
      aria-labelledby={headingId}
      data-scope-venue={scope.venueId}
    >
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.statusPill} onAnimationEnd={() => setSettledId(freshId)}>
            <BrandMark state={settling ? "done" : "still"} className={styles.headerMark} />
            <h2 id={headingId} className={styles.title}>Ask Terroir</h2>
          </div>

          <div className={`${styles.headerActions} ${past.actions}`}>
            <button ref={pastButtonRef} type="button" className={styles.iconButton} onClick={() => (pastOpen ? closePast() : openPast())} aria-expanded={pastOpen} aria-label="Past chats" title="Past chats">
              <History className={styles.icon} aria-hidden="true" />
            </button>
            {/* An empty chat has nothing to reload or leave. */}
            {state.conversationId || state.canStartNew || locked ? <>
            <button type="button" className={styles.iconButton} onClick={() => void state.reload()} disabled={!state.conversationId || locked} aria-label="Reload chat" title="Reload chat">
              <RotateCcw className={styles.icon} aria-hidden="true" />
            </button>
            <button type="button" className={styles.newThreadBtn} onClick={startNewChat} disabled={!state.canStartNew || locked} aria-label="New chat" title="Start a new chat. This one stays in Past chats.">
              <Plus className={styles.icon} aria-hidden="true" />
              <span className={past.newChatLabel}>New chat</span>
            </button>
            </> : null}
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

      <LeaveGuard hold={hold} leaving={leaving} shown={visible && isOpen} onLeave={() => onOpenChange?.(false)} />
      <AssistantMessages state={state} chats={chats} onScreen={onScreen} pastOpen={pastOpen} onOpenPast={openPast} />
      {pastOpen ? (
        <PastChats status={chats.status} chats={chats.chats} message={chats.message} venueLabel={venueLabel} openId={state.conversationId}
          locked={locked} forgetting={chats.forgetting} problem={chats.problem}
          onOpen={openChat} onForget={forgetChat} onClearProblem={chats.clearProblem} onRetry={chats.load} onClose={closePast} />
      ) : null}

      <div className={past.threadPane} hidden={pastOpen}>
      <div ref={threadRef} className={styles.threadWrap} role="log" aria-live="polite" aria-label="Ask Terroir conversation">
        {isEmpty ? (
          <div className={styles.heroWrap}>
            <h3 className={styles.heroTitle}>What do you need?</h3>
            <div className={styles.starterList} role="group" aria-label="Quick starter questions">
              {lastChat ? (
                <button type="button" className={styles.starterRow} disabled={locked} onClick={() => openChat(lastChat)}>
                  <span>Continue newest chat</span>
                  <span className={styles.starterNote}>{lastChat.firstQuestion}</span>
                </button>
              ) : null}
              {starters.map(({ prompt, title, noteId }) => (
                <button key={prompt} type="button" className={styles.starterRow} aria-label={title} aria-describedby={noteId} disabled={locked} onClick={() => send(prompt)}>{title}</button>
              ))}
            </div>
            {handOff}
            <p className={styles.emptyState}>Stock only changes after someone confirms.</p>
          </div>
        ) : (
          <>
          <EarlierTurns key={state.conversationId} {...state.earlier} />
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
                hold={hold}
                onHolding={(id, now) => setHolding((all) => ((all[id] ?? null) === now ? all : { ...all, [id]: now }))}
                shown={threadShown}
              />
            ))}
            {pending ? <AssistantPendingItem question={pending} stopping={state.stopping} /> : null}
          </ol>
          {/* A question on its way could be lost, so the link waits for its answer. */}
          {state.busy ? null : handOff}
          </>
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
            {(about) => `We may already have “${isEmpty ? title : chip}”, so tapping it sends it as it was, about ${about}.${state.canAskAfresh(again) ? AFRESH : ""}`}
          </ResendContext>
        ))}
        <ResendContext attempt={inBox} onScreen={onScreen} id={boxNoteId} className={styles.resendNote}>
          {(about) => `We may already have this question, so Ask sends it as it was, about ${about}.${state.canAskAfresh(inBox) ? AFRESH : ""}`}
        </ResendContext>
        {state.alsoAlone(state.draft) ? (
          <p className={styles.resendNote} role="status">We may already have this question in a chat of its own. Ask sends it here as a new question.</p>
        ) : null}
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
