"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { PastChat } from "./assistant-api";
import type { PastChatsState } from "./use-past-chats";
import shared from "./pilot-assistant.module.css";
import styles from "./past-chats.module.css";

type Props = PastChatsState & {
  venueLabel: string;
  openId: string | null;
  /** A question is on its way or a chat is loading: the open chat can't be changed yet. */
  locked: boolean;
  onOpen: (id: string) => void;
  /** Answers what went wrong, null when the chat is gone, or undefined when nobody is waiting any more. */
  onForget: (id: string) => Promise<string | null | undefined>;
  onRetry: () => void;
  onClose: () => void;
};

function startedAt(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const detailOf = (chat: PastChat, open: boolean) =>
  [startedAt(chat.createdAt), `${chat.lastTurn} ${chat.lastTurn === 1 ? "question" : "questions"}`, open ? "Open now" : ""].filter(Boolean).join(" · ");

export function PastChats({ status, chats, message, venueLabel, openId, locked, onOpen, onForget, onRetry, onClose }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const forgetButtons = useRef(new Map<string, HTMLElement>());
  const returnTo = useRef<string | null>(null);

  useEffect(() => { headingRef.current?.focus(); }, []);

  // The Forget button is drawn again once the question is answered with Keep it, so focus goes back after that.
  useEffect(() => {
    if (asking !== null || returnTo.current === null) return;
    forgetButtons.current.get(returnTo.current)?.focus();
    returnTo.current = null;
  }, [asking]);

  function keep(id: string) {
    if (forgetting) return;
    returnTo.current = id;
    setAsking(null);
    setProblem(null);
  }

  async function forget(id: string) {
    if (forgetting) return;
    setForgetting(true);
    setProblem(null);
    const wrong = await onForget(id);
    if (wrong === undefined) return;
    setForgetting(false);
    setProblem(wrong);
    if (wrong !== null) return;
    setAsking(null);
    headingRef.current?.focus();
  }

  // Escape steps back once: out of the question first, then out of the list, and only then does it reach the panel around it.
  useEffect(() => {
    const panel = panelRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (asking) keep(asking);
      else onClose();
    };
    panel?.addEventListener("keydown", onKeyDown);
    return () => panel?.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div ref={panelRef} className={styles.panel} role="region" aria-label="Past chats">
      <div className={styles.head}>
        <h3 ref={headingRef} tabIndex={-1} className={styles.title}>Past chats</h3>
        <PressButton tone="secondary" className={shared.glassActionBtn} onClick={onClose}>Back to chat</PressButton>
      </div>
      <p className={styles.note}>Your newest 20 chats at {venueLabel}. Other people here can’t open them.</p>
      {locked ? <p className={styles.note}>You can open or forget a chat once the current one is ready.</p> : null}

      {status === "loading" ? <p className={styles.note} role="status">Loading your chats…</p> : null}
      {status === "failed" ? (
        <div className={shared.alertBanner} role="alert">
          <p className={shared.alertText}>{message}</p>
          <PressButton tone="secondary" className={shared.glassActionBtn} onClick={onRetry}>Try again</PressButton>
        </div>
      ) : null}
      {status === "ready" && chats.length === 0 ? <p className={styles.note} role="status">No past chats here yet.</p> : null}

      {status !== "failed" && chats.length > 0 ? (
        <ul className={styles.list}>
          {chats.map((chat) => (
            <li key={chat.id} className={styles.row} data-chat={chat.id}>
              <div className={styles.rowMain}>
                <button type="button" className={styles.openBtn} disabled={locked || forgetting} aria-current={chat.id === openId || undefined}
                  onClick={() => onOpen(chat.id)}>
                  <span className={styles.question}>{chat.firstQuestion}</span>
                  <span className={styles.detail}>{detailOf(chat, chat.id === openId)}</span>
                </button>
                {asking === chat.id ? null : (
                  <PressButton ref={(node) => { if (node) forgetButtons.current.set(chat.id, node); else forgetButtons.current.delete(chat.id); }} tone="secondary" className={shared.glassActionBtn} disabled={locked || forgetting}
                    aria-label={`Forget: ${chat.firstQuestion}`} onClick={() => { setProblem(null); setAsking(chat.id); }}>
                    Forget
                  </PressButton>
                )}
              </div>
              {asking === chat.id ? (
                <div className={styles.confirm} role="group" aria-label="Forget this chat?">
                  <p className={styles.note}>
                    Forget this chat? This can’t be undone. Stock stays as it is, and so does anything it prepared for you to confirm.
                  </p>
                  {problem ? <p className={shared.inlineError} role="alert">{problem}</p> : null}
                  <div className={styles.confirmActions}>
                    <PressButton tone="secondary" className={shared.glassActionBtn} disabled={forgetting} autoFocus onClick={() => keep(chat.id)}>
                      Keep it
                    </PressButton>
                    <PressButton tone="secondary" className={shared.glassActionBtn} disabled={forgetting || locked} onClick={() => void forget(chat.id)}>
                      {forgetting ? "Forgetting…" : "Forget chat"}
                    </PressButton>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
