"use client";

import { useEffect, useRef, useState } from "react";
import { Ban } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { readSafety } from "./safety-api";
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
  /** The same for a mute: they are out of the reader's lists then. */
  onMuted?: () => void;
  /** Called when the sheet closes and a block or a mute never got a clear answer: it may have been saved. */
  onUnsure?: () => void;
};

type Kind = "block" | "mute";
const DONE = {
  block: { title: "Blocked", text: "You don’t see each other while you’re signed in. You can undo this on your Safety page, but a follow or a place in a club does not come back." },
  mute: { title: "Muted", text: "They are out of your lists now, with any message request from them. A chat you are both in stays, but in a club’s chat you don’t see what they write. You can undo this on your Safety page." },
} as const satisfies Record<Kind, { title: string; text: string }>;

/** Blocks a person, or mutes them instead. Shows nothing to a visitor. */
export function BlockButton({ memberId, accountId, ...told }: BlockButtonProps) {
  if (accountId === null) return null;
  return <Block key={`${accountId} ${memberId}`} memberId={memberId} accountId={accountId} {...told} />;
}

function Block({ memberId, accountId, onBlocked, onMuted, onUnsure }: { memberId: string; accountId: string } & Pick<BlockButtonProps, "onBlocked" | "onMuted" | "onUnsure">) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Kind | null>(null);
  const [asked, setAsked] = useState<Kind | null>(null);
  /** A block in this sheet never got an answer. */
  const [maybeBlocked, setMaybeBlocked] = useState(false);
  /** The same for a mute. */
  const [maybeMuted, setMaybeMuted] = useState(false);
  const { send, busy, problem, code, reset } = useSafetyCommand(accountId);
  const opener = useRef<HTMLButtonElement>(null);
  /** A suspended person loses their own place where anybody else would end the other's. Nothing stands here while that isn't known. */
  const [isSuspended, setIsSuspended] = useState(false);
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    void readSafety({ view: "standing" }, accountId, stop.signal).then((sent) => {
      if (!stop.signal.aborted && sent.ok) setIsSuspended(sent.value.suspension !== null);
    }, () => undefined);
    return () => stop.abort();
  }, [open, accountId]);

  async function choose(kind: Kind) {
    if (asked === "block" && code === "unknown") setMaybeBlocked(true);
    if (asked === "mute" && code === "unknown") setMaybeMuted(true);
    setAsked(kind);
    if (await send({ kind, memberId })) setSaved(kind);
  }

  function close() {
    setOpen(false);
    setSaved(null);
    setMaybeBlocked(false);
    setMaybeMuted(false);
    setIsSuspended(false);
    reset();
    if (saved === "block") { onBlocked?.(); return; }
    if (saved === "mute") onMuted?.();
    if (maybeBlocked || (saved === null && (maybeMuted || code === "unknown"))) onUnsure?.();
  }

  return (
    <>
      <button ref={opener} type="button" className={`${styles.trigger} focus-ring`} onClick={() => setOpen(true)}>
        <Ban size={18} aria-hidden="true" />Block or mute
      </button>
      {open ? (
        <SafetySheet title={saved ? DONE[saved].title : "Block this person?"} opener={opener} notice={isSuspended ? `suspended ${problem}` : problem} busy={busy} onClose={close}>
          {saved ? (
            <>
              <p className={styles.text}>{DONE[saved].text}</p>
              {saved === "mute" && maybeBlocked ? <p className={styles.text}>We don’t know if your block before that was saved too. Your Safety page shows it.</p> : null}
              <div className={styles.actions}><PressButton onClick={close}>Close</PressButton></div>
            </>
          ) : (
            <>
              <p className={styles.text}>
                While you’re signed in, you don’t see each other’s profile and posts, or what the other writes in a club’s chat. Neither can send the other a
                message, and any follow between you ends. We don’t tell them, but they may notice.
              </p>
              <p className={styles.text}>If one of you runs a club that the other is in, one of you loses that place, and undoing the block doesn’t bring it back.</p>
              <p role="status" className={`${styles.text} empty:hidden`}>{isSuspended ? "While you’re suspended, blocking somebody who is in a club you run takes you out of it, if someone else can run it." : ""}</p>
              <p className={styles.text}>What you share with everyone can still be read by anyone who is signed out.</p>
              <p className={styles.text}>Muting only takes them out of your lists, with any message request from them. A chat you are both in stays, but in a club’s chat you don’t see what they write. They can’t tell.</p>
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
