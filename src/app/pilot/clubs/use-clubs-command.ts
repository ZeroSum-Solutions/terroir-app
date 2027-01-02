"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { clubsCommandSchema, eventsCommandSchema } from "@/domains/pilot/clubs/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { finishRequestKey, requestKeyFor } from "../setup/setup-api";
import { answerTo, sendClubs, type Command, type Refused, type ResultOf, type Sent } from "./clubs-api";

export type ClubsSender = ReturnType<typeof useClubsCommand>;
type Screen = {
  /** What the screen was read from: another value after every read of it that was answered, and null after a refusal. */ shows?: unknown;
  /** Reads the screen again. */ reread?: () => void; /** The visit it is. A refusal is dropped with the next one, because by then it may be untrue. */ check?: unknown;
};

const LOOKED_AGAIN: Refused = { ok: false, code: "refused", words: "We didn’t get a clear answer, so we looked again. This page shows how it is now." };
/** What a form sends. It is done once, however often it is sent. */
export type ClubChange = Extract<Command, { kind: "start_club" | "save_club" }>;
export const isClubChange = (command: Command): command is ClubChange => command.kind === "start_club" || command.kind === "save_club";
export type EventChange = Extract<Command, { kind: "plan_event" | "save_event" | "save_wines" }>;
export const isEventChange = (command: Command): command is EventChange => command.kind === "plan_event" || command.kind === "save_event" || command.kind === "save_wines";
/** Whatever a form sends. */
export type FormChange = ClubChange | EventChange;
export const formChangeSchema = z.union([clubsCommandSchema.refine(isClubChange), eventsCommandSchema.refine(isEventChange)]);
/** Where its key is kept in this tab. Each club and each tasting has its own place, or changing one would lose the key of another. Null for what isn't sent by a form. */
function slotOf(command: Command): string | null {
  if (isClubChange(command)) return command.kind === "start_club" ? "club:new" : `club:${command.clubId}`;
  if (!isEventChange(command)) return null;
  return command.kind === "plan_event" ? `event:new:${command.clubId}` : `event:${command.eventId}${command.kind === "save_wines" ? ":wines" : ""}`;
}
/** The answer to one that was sent by a form that has gone since. Null once it has come. */
export const answerOnItsWay = <C extends FormChange>(accountId: string, command: C) => answerTo<C>(requestKeyFor(accountId, slotOf(command)!, command));

/**
 * Sends one command at a time. What a form sends (see `slotOf`) keeps its key after an answer that never came, also when the page
 * goes meanwhile, so sending the same again does it once. Every other command gets a new key for each press: the port answers
 * `unchanged` when it is already so, and an old key would bring back an old answer after something changed on another device.
 *
 * After anything but a yes the screen may be old, so it is read again. An answer that never came stays a problem until then.
 */
export function useClubsCommand(accountId: string, { shows, reread, check }: Screen = {}) {
  const [busy, setBusy] = useState<Command | null>(null);
  const [failed, setFailed] = useState<{ refused: Refused; shows: unknown; check: unknown } | null>(null);
  const sending = useRef(false), now = useRef({ shows, check });
  // The last one of a club without a clear answer. This tab may not be able to keep its key.
  const open = useRef<{ text: string; operationKey: string } | null>(null);
  useEffect(() => { now.current = { shows, check }; }, [shows, check]);
  const isUnknown = failed?.refused.code === "unknown";
  if (isUnknown && shows != null && shows !== failed.shows) setFailed({ refused: LOOKED_AGAIN, shows, check });

  /**
   * Null for a second press, which can come before the button is drawn as busy. `isAgain`: it was sent before, without a clear
   * answer. `onItsWay`: its answer, when a page before this one sent it.
   */
  async function send<C extends Command>(command: C, { isAgain, onItsWay }: { isAgain?: boolean; onItsWay?: Promise<Sent<ResultOf<C>>> | null } = {}): Promise<Sent<ResultOf<C>> | null> {
    if (sending.current) return null;
    sending.current = true;
    const slot = slotOf(command), text = JSON.stringify(command);
    const operationKey = slot === null ? crypto.randomUUID() : open.current?.text === text ? open.current.operationKey : requestKeyFor(accountId, slot, command);
    if (slot !== null) open.current = { text, operationKey };
    setBusy(command);
    setFailed(null);
    const sent = await (onItsWay ?? sendClubs({ version: 1, accountId, operationKey, command }, isAgain));
    sending.current = false;
    setBusy(null);
    if (slot !== null && (sent.ok || !sent.unclear)) {
      finishRequestKey(accountId, slot, operationKey);
      open.current = null;
    }
    if (sent.ok) return sent;
    setFailed({ refused: sent, ...now.current });
    reread?.();
    if (sent.code === "SETUP_AUTH_REQUIRED" || sent.code === ACCOUNT_CHANGED) recheckAccount();
    return sent;
  }

  return {
    send, busy, problem: failed && (isUnknown || failed.check === check) ? failed.refused : null,
    /** Drops a refusal that was read. What nobody knows yet stays, but for `all`. */ forget: (all?: "all") => { if (all || !isUnknown) setFailed(null); },
  };
}
