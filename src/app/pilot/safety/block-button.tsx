"use client";

import { useState } from "react";
import { Ban } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { SafetySheet, SheetProblem } from "./safety-sheet";
import styles from "./safety.module.css";
import { useSafetyCommand } from "./use-safety-command";

export type BlockButtonProps = {
  /** The other person's public member id. */
  memberId: string;
  /** The signed-in account the page was read for, or null for a visitor. */
  accountId: string | null;
  /** Called once a saved block has been read and closed, so the screen can drop what the reader no longer sees. */
  onBlocked?: () => void;
};

type Kind = "block" | "mute";
const DONE = {
  block: { title: "Blocked", text: "You don’t see each other while you’re signed in. You can undo this on your Safety page, but a follow does not come back." },
  mute: { title: "Muted", text: "They are out of your lists now. You can undo this on your Safety page." },
} as const satisfies Record<Kind, { title: string; text: string }>;

/** Blocks a person, or mutes them instead. Shows nothing to a visitor. */
export function BlockButton({ memberId, accountId, onBlocked }: BlockButtonProps) {
  if (accountId === null) return null;
  return <Block key={`${accountId} ${memberId}`} memberId={memberId} accountId={accountId} onBlocked={onBlocked} />;
}

function Block({ memberId, accountId, onBlocked }: { memberId: string; accountId: string; onBlocked?: () => void }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Kind | null>(null);
  const [asked, setAsked] = useState<Kind | null>(null);
  /** A block that never got an answer came before the mute. */
  const [maybeBlocked, setMaybeBlocked] = useState(false);
  const { send, busy, problem, code, reset } = useSafetyCommand(accountId);

  async function choose(kind: Kind) {
    setMaybeBlocked(kind === "mute" && (maybeBlocked || (asked === "block" && code === "unknown")));
    setAsked(kind);
    if (await send({ kind, memberId })) setSaved(kind);
  }

  function close() {
    setOpen(false);
    setSaved(null);
    setMaybeBlocked(false);
    reset();
    if (saved === "block") onBlocked?.();
  }

  return (
    <>
      <button type="button" className={`${styles.trigger} focus-ring`} onClick={() => setOpen(true)}>
        <Ban size={18} aria-hidden="true" />Block or mute
      </button>
      {open ? (
        <SafetySheet title={saved ? DONE[saved].title : "Block this person?"} notice={problem} busy={busy} onClose={close}>
          {saved ? (
            <>
              <p className={styles.text}>{DONE[saved].text}</p>
              {maybeBlocked ? <p className={styles.text}>We don’t know if your block before that was saved too. Your Safety page shows it.</p> : null}
              <div className={styles.actions}><PressButton onClick={close}>Close</PressButton></div>
            </>
          ) : (
            <>
              <p className={styles.text}>
                While you’re signed in, you don’t see each other’s profile and posts, and neither can write to the other. Any follow between you ends. We
                don’t tell them, but they may notice.
              </p>
              <p className={styles.text}>What you share with everyone can still be read by anyone who is signed out.</p>
              <p className={styles.text}>Muting only takes them out of your lists. They can’t tell.</p>
              {problem ? <SheetProblem>{problem}</SheetProblem> : null}
              <div className={styles.actions}>
                <PressButton tone="danger" busy={busy && asked === "block"} disabled={busy} onClick={() => choose("block")}>
                  {busy && asked === "block" ? "Blocking…" : "Block"}
                </PressButton>
                <PressButton busy={busy && asked === "mute"} disabled={busy} onClick={() => choose("mute")}>
                  {busy && asked === "mute" ? "Muting…" : "Mute instead"}
                </PressButton>
                <PressButton disabled={busy} onClick={close}>Not now</PressButton>
              </div>
            </>
          )}
        </SafetySheet>
      ) : null}
    </>
  );
}
