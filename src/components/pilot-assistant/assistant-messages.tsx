"use client";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { AssistantEntityContext } from "./assistant-api";
import { ResendContext } from "./context-chip";
import { NOTICE_ACTIONS } from "./turn-attempt";
import type { useAssistantConversation } from "./use-assistant-conversation";
import type { usePastChats } from "./use-past-chats";
import past from "./past-chats.module.css";
import styles from "./pilot-assistant.module.css";

type Props = {
  state: ReturnType<typeof useAssistantConversation>;
  chats: ReturnType<typeof usePastChats>;
  onScreen: { route: string; entity: AssistantEntityContext | null };
  pastOpen: boolean;
  onOpenPast: () => void;
};

/** What went wrong or needs to be known, above the thread, each with what the person can do about it. */
export function AssistantMessages({ state, chats, onScreen, pastOpen, onOpenPast }: Props) {
  const { locked } = state;
  return (
    <>
      {state.alert ? (
        <div className={styles.alertBanner} role="alert" data-alert-kind={state.alert.kind}>
          <p className={styles.alertText}>{state.alert.message}</p>
          <ResendContext attempt={state.resends.retry} onScreen={onScreen} className={styles.alertText}>{(about) => `Retry asks about ${about}.`}</ResendContext>
          {state.retrySends ? <p className={styles.alertText} data-retry-sends="">Retry sends “{state.retrySends}”.</p> : null}
          {state.replaced ? <p className={styles.alertText}>You changed your question. Ask sends it as it is now.</p> : null}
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
            <PressButton tone="secondary" className={styles.glassActionBtn} onClick={onOpenPast}>Past chats</PressButton>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
