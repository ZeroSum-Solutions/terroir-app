"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

/** What ends a follow asks once more, because it can't be taken back from this side alone. */
export const ENDINGS = {
  followers: { act: "remove_follower", button: "Remove", ask: (who: ReactNode) => <>{who} stops seeing what you share with your followers. They can follow you or ask again.</>, yes: "Yes, remove", keep: "Keep this follower" },
  following: { act: "unfollow", button: "Unfollow", ask: (who: ReactNode) => <>You stop seeing what {who} shares with followers. To follow again, you may have to wait for a yes.</>, yes: "Yes, unfollow", keep: "Keep following" },
} as const;

/** The question. It takes the focus when it opens, and whoever opened it takes it back when it closes. */
export function AskEnding({ ending, label, who, busy, sending, onYes, onKeep }: {
  ending: (typeof ENDINGS)[keyof typeof ENDINGS];
  /** What a screen reader calls the question. */
  label: string;
  /** The person inside the sentence. */
  who: ReactNode;
  /** Nothing can be pressed now. `sending`: because the yes to this question is being sent. */
  busy: boolean; sending: boolean;
  onYes: () => void; onKeep: () => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => { group.current?.focus(); }, []);
  return (
    <div ref={group} tabIndex={-1} role="group" aria-label={label} className="grid gap-sm rounded-card border border-risk-ink bg-risk-wash p-md focus-ring">
      <p className="wrap-anywhere">{ending.ask(who)}</p>
      <div className="flex flex-wrap gap-xs">
        <PressButton size="sm" tone="danger" busy={sending} disabled={busy} onClick={onYes}>{sending ? "Saving…" : ending.yes}</PressButton>
        <PressButton size="sm" disabled={busy} onClick={onKeep}>{ending.keep}</PressButton>
      </div>
    </div>
  );
}
