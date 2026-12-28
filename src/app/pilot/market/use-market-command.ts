"use client";

import { useCallback, useRef, useState } from "react";

import type { MarketCommand } from "@/domains/pilot/market/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { usePage, useStaysUntil } from "./held-words";
import { sendMarket, STILL_UNSURE, type Refused, type ResultOf } from "./market-api";

/** Refusals that come before the server looks for an answer it gave to this key. They say nothing about an earlier try. */
const ASKED_FIRST: readonly Refused["code"][] = ["not_ready", "refused", "SETUP_AUTH_REQUIRED", "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED", ACCOUNT_CHANGED, "MARKET_REQUEST_INVALID"];
/** Which of the commands without a clear answer may have been carried out all the same: the one that was sent last, or another one before it. */
export type Doubt = { ofThis: boolean; ofEarlier: boolean };
export const NO_DOUBT: Doubt = { ofThis: false, ofEarlier: false };
export const isAny = ({ ofThis, ofEarlier }: Doubt) => ofThis || ofEarlier;
/** Reads again what a screen shows. Without a doubt given something was carried out, and with none in it nothing was. */
export type ReadAgain = (doubt?: Doubt) => Promise<void>;

/**
 * Sends one command at a time. A command keeps its key until an answer proves it, also after a refusal, so sending the same again does
 * it once. A `replayed` answer is that of the earlier try. The listing may have moved on since, so a screen reads it again before it
 * says what stands now.
 */
export function useMarketCommand(accountId: string) {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<{ no: Refused; problem: Refused; doubt: Doubt; until: number } | null>(null);
  const kept = useRef<{ command: string; operationKey: string; doubt: Doubt } | null>(null);
  const sending = useRef(false);
  const { check } = usePage(), staysUntil = useStaysUntil();

  /**
   * `onNo` hears of every try that didn't prove itself. `readAgain` shows what stands now, after a doubt or a no from Market itself. Any
   * other no is about the person, and a read would only get it too.
   */
  async function send<C extends MarketCommand>(command: C, readAgain?: (doubt: Doubt) => Promise<void>, onNo?: (isUnsure: boolean) => void): Promise<ResultOf<C> | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const text = JSON.stringify(command), before = kept.current;
    // A doubt about one try outlives a change of its words: the first may be saved whatever becomes of the next.
    const { operationKey, doubt: was } = kept.current = before?.command === text ? before
      : { command: text, operationKey: crypto.randomUUID(), doubt: { ofThis: false, ofEarlier: before !== null && isAny(before.doubt) } };
    sending.current = true;
    setBusy(true);
    setFound(null);
    const sent = await sendMarket(accountId, operationKey, command);
    sending.current = false;
    setBusy(false);
    if (sent.ok) {
      kept.current = null;
      return sent.value;
    }
    // The server looks for an earlier answer to this key first, so most refusals prove that this command did nothing. None says anything about another one.
    const doubt = { ofThis: sent.code === "unknown" || (was.ofThis && ASKED_FIRST.includes(sent.code)), ofEarlier: was.ofEarlier };
    kept.current = { command: text, operationKey, doubt };
    const isRecheck = sent.code === ACCOUNT_CHANGED;
    setFound({ no: sent, problem: isAny(doubt) && sent.code !== "unknown" ? { ...sent, words: STILL_UNSURE } : sent, doubt, until: staysUntil() + (isRecheck ? 1 : 0) });
    onNo?.(isAny(doubt));
    if (isRecheck) recheckAccount();
    else if (isAny(doubt) || sent.code.startsWith("MARKET_")) void readAgain?.(doubt);
    return null;
  }

  /** For when a read has shown what became of what was sent. The same command after that is a new decision, not another try. A plain no still stands. */
  const know = useCallback(() => {
    kept.current = null;
    setFound((last) => (last && last.no.code !== "unknown" ? { ...last, problem: last.no, doubt: NO_DOUBT } : null));
  }, []);
  /** The same, and nothing that was said about it matters any more. */
  const forget = useCallback(() => {
    setFound(null);
    kept.current = null;
  }, []);

  // A plain no goes when the person comes back to the page: they may have settled it by then, and everything is read again.
  const shown = found && (check <= found.until || isAny(found.doubt)) ? found : null;
  return { send, busy, problem: shown?.problem ?? null, doubt: shown?.doubt ?? NO_DOUBT, isUnsure: shown !== null && isAny(shown.doubt), know, forget };
}
export type MarketSender = ReturnType<typeof useMarketCommand>;
