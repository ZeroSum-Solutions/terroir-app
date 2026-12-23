"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { MAX_STOCK_LEVEL, parseLevel, type SaveStockLevelRequest, type StockLevel } from "@/domains/pilot/stock-levels/contract";
import { useAnswerGuard, useLeaveGuard } from "../../setup/setup-api";
import { announceLevelChange, levelWords, onLevelChange, readLevel, sendLevel, type LevelTarget } from "./levels-api";
import { keepPendingLevel, pendingLevel, settlePendingLevel } from "./pending-level";

export type Notice = { tone: "ok" | "risk"; text: string };

const UNCONFIRMED: Notice = { tone: "risk", text: "We couldn’t confirm whether that was saved. Send it again: nothing is saved twice. Or check what is saved." };
const SIGNED_OUT: Notice = { tone: "risk", text: "We couldn’t confirm whether that was saved. Sign in again, then send it again: nothing is saved twice." };
const LOOK_FAILED = "We couldn’t load the number saved now. Check what is saved before you try again.";
const textOf = (level: Pick<StockLevel, "minPackages">) => level.minPackages?.toString() ?? "";

/**
 * One wine's level while someone edits it. A save goes out once per press, from the version on screen. When its answer
 * is unknown the number is locked until the person sends the same request again or looks at what is saved.
 * `onLost` ends the form: this level can't be set here now.
 */
export function useLevel(target: LevelTarget, level: StockLevel, onLost: (words: string | null) => void) {
  const [stored, setStored] = useState(level);
  const [pending, setPending] = useState<SaveStockLevelRequest | null>(() => pendingLevel(target));
  const [text, setText] = useState(() => textOf(pending ?? level));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(pending ? UNCONFIRMED : null);
  const [invalid, setInvalid] = useState(false);
  /** The number stored now is not known, so nothing can be sent before a look. */
  const [mustLook, setMustLook] = useState(false);
  const working = useRef(false), step = useRef(0);
  const answerGuard = useAnswerGuard();
  const me = useId();
  const typed = parseLevel(text), changed = typed !== stored.minPackages;
  useLeaveGuard(busy || pending !== null || changed);

  const show = (next: StockLevel) => { setStored(next); setMustLook(false); };
  /** Runs one piece of work at a time, so two quick presses are one. */
  async function alone(work: (here: () => boolean) => Promise<void>) {
    if (working.current) return;
    working.current = true;
    step.current += 1;
    setBusy(true); setNotice(null); setInvalid(false);
    const here = answerGuard();
    try { await work(here); } finally {
      working.current = false;
      if (here()) setBusy(false);
    }
  }

  async function send(request: SaveStockLevelRequest, repeat: boolean, here: () => boolean) {
    const answer = await sendLevel(request);
    // A known answer ends the request it belongs to, also when this screen has moved on.
    if (answer.kind !== "unknown") settlePendingLevel(target, request);
    if (answer.kind === "saved") announceLevelChange(target, me);
    if (!here()) return;
    if (answer.kind === "unknown") {
      setPending(request); setNotice(answer.signedOut ? SIGNED_OUT : UNCONFIRMED);
      return;
    }
    setPending(null);
    if (answer.kind === "saved") {
      const saved = { ...stored, minPackages: answer.data.minPackages, levelVersion: answer.data.levelVersion };
      if (!answer.data.replayed) {
        show(saved); setText(textOf(saved)); setNotice({ tone: "ok", text: `Saved: ${levelWords(saved)}.` });
        return;
      }
      // A repeated answer is as old as the first save. What is stored now may already be someone else's number.
      const now = await readLevel(target);
      if (!here()) return;
      if (now.kind === "hidden") return onLost(`Your number was saved: ${levelWords(saved)}. It can’t be changed here now.`);
      if (now.kind === "failed") {
        setMustLook(true); setNotice({ tone: "risk", text: `Your number was saved: ${levelWords(saved)}. ${LOOK_FAILED}` });
        return;
      }
      show(now.level); setText(textOf(now.level));
      setNotice({ tone: "ok", text: now.level.levelVersion === saved.levelVersion ? `Saved: ${levelWords(saved)}.`
        : `Your number was saved, and it was changed again after that. It is now ${levelWords(now.level)}.` });
      return;
    }
    // The right to set it is checked before an earlier answer is looked up, so this says nothing about the first try.
    if (answer.kind === "denied" && repeat) return onLost("You can’t set this number any more, so we couldn’t confirm whether your last one was saved.");
    if (answer.kind !== "stale") { setNotice({ tone: "risk", text: answer.message }); return; }
    const now = await readLevel(target);
    if (!here()) return;
    if (now.kind === "hidden") return onLost(answer.message);
    if (now.kind === "failed") { setMustLook(true); setNotice({ tone: "risk", text: `${answer.message} ${LOOK_FAILED}` }); return; }
    // The typed number stays. The next press is made from what is stored now, which the message names.
    show(now.level);
    setNotice({ tone: "risk", text: `${answer.message} It is now ${levelWords(now.level)}.` });
  }

  const save = () => alone(async (here) => {
    // Another editor of this wine on the page may have left a save without an answer.
    const left = pendingLevel(target);
    if (left) { setPending(left); setText(textOf(left)); setNotice(UNCONFIRMED); return; }
    if (!changed || mustLook) return;
    if (typed === undefined) {
      setInvalid(true);
      setNotice({ tone: "risk", text: `Enter a whole number from 1 to ${MAX_STOCK_LEVEL.toLocaleString("en-US")}, or leave it empty for no level.` });
      return;
    }
    const { account: _account, ...wine } = target;
    const request = { ...wine, requestKey: crypto.randomUUID(), expectedVersion: stored.levelVersion, minPackages: typed };
    keepPendingLevel(target, request);
    await send(request, false, here);
  });

  const sendAgain = () => alone(async (here) => { if (pending) await send(pending, true, here); });

  /**
   * Looks at what is stored, which frees the number again. If the unanswered save still arrives after this look, the
   * next save was made from an older version than it left, so it is refused and nothing is overwritten unseen.
   */
  const look = () => alone(async (here) => {
    const now = await readLevel(target);
    if (!here()) return;
    if (now.kind === "failed") { setNotice({ tone: "risk", text: "What is saved can’t be loaded right now. Try again in a moment." }); return; }
    if (pending) settlePendingLevel(target, pending);
    setPending(null);
    if (now.kind === "hidden") return onLost("This number can’t be changed here now.");
    show(now.level);
    const waiting = pending !== null && now.level.levelVersion === pending.expectedVersion;
    if (pending && !waiting) setText(textOf(now.level));
    setNotice(waiting ? { tone: "risk", text: `Your number isn’t saved so far. It is still ${levelWords(now.level)}. Save again, or enter another number.` }
      : { tone: "ok", text: `Saved now: ${levelWords(now.level)}.` });
  });

  /** Someone may have changed it on another phone while this page was away. What is typed stays. */
  const refresh = useEffectEvent(async () => {
    if (working.current || pending) return;
    const at = (step.current += 1), here = answerGuard();
    const now = await readLevel(target);
    if (!here() || at !== step.current || now.kind === "failed") return;
    if (now.kind === "hidden") return onLost(changed ? "This number can’t be changed here now. What you typed wasn’t saved." : null);
    if (now.level.levelVersion === stored.levelVersion) { setMustLook(false); return; }
    show(now.level);
    if (changed) setNotice({ tone: "risk", text: `Someone changed this. It is now ${levelWords(now.level)}. What you typed isn’t saved.` });
    else { setText(textOf(now.level)); setNotice(null); }
  });
  useEffect(() => {
    const returned = () => void refresh();
    window.addEventListener("terroir:session-changed", returned);
    const quiet = onLevelChange(target.venueId, (packageId, from) => { if (packageId === target.packageId && from !== me) void refresh(); });
    return () => { window.removeEventListener("terroir:session-changed", returned); quiet(); };
  }, [target, me]);

  return {
    text, busy, notice, invalid, pending, mustLook, canSave: changed && !mustLook && pending === null, locked: busy || pending !== null,
    type: (value: string) => { setText(value); setInvalid(false); if (!mustLook) setNotice(null); },
    save, sendAgain, look,
  };
}
