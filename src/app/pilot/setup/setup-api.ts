"use client";

import { useSearchParams } from "next/navigation";
import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { z } from "zod";
import { isPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { limitRead, readFetch, ReadTimeoutError } from "@/lib/pilot/read-fetch";

export const INPUT = "mt-xs min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled disabled:cursor-not-allowed aria-invalid:border-risk-ink";
export const CARD = "rounded-card border border-rule bg-surface p-lg shadow-card";
export const PRIMARY_LINK = "inline-flex min-h-11 items-center gap-sm rounded-pill bg-primary px-lg text-control font-semibold text-seal-ink transition-colors hover:bg-primary-hover hover:text-on-inverse focus-ring";

export type Refused = { ok: false; status: number; code: string; message: string };
export type Sent<T> = { ok: true; data: T } | Refused;

// A send with no answer may have been saved, so its words never say that it was not. A read saves nothing.
const NO_ANSWER = {
  send: "We couldn't reach Terroir, so we don't know if this was saved. Check the connection and send it again; nothing is saved twice.",
  read: "We couldn't reach Terroir. Check the connection and try again.",
};
export const UNREADABLE = {
  send: "Terroir sent an answer this page can't read, so we don't know if this was saved. Send it again from this screen; nothing is saved twice.",
  read: "Terroir sent an answer this page can't read.",
};

type Answer = { response: Response; payload: unknown };
async function answerOf(sent: Promise<Response>): Promise<Answer> {
  const response = await sent;
  return { response, payload: await response.json().catch(() => null) };
}

/**
 * Sends one request and reads the route's `{ code, message }` refusal shape. Never throws. Without a body it is a
 * read, which ends at the shared time limit and waits while someone signs out. A send does neither: it may already
 * be saved.
 */
export async function sendSetup<T>(url: string, schema: z.ZodType<T>, options: { body?: unknown; signal?: AbortSignal } = {}): Promise<Sent<T>> {
  const kind = options.body === undefined ? "read" : "send";
  try {
    const { response, payload } = options.body === undefined
      ? await limitRead((signal) => answerOf(readFetch(url, { cache: "no-store", signal })), options.signal)
      : await answerOf(fetch(url, { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(options.body), signal: options.signal }));
    if (response.ok) {
      const parsed = schema.safeParse(payload);
      return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 502, code: "SETUP_UNREADABLE", message: UNREADABLE[kind] };
    }
    const body = (payload && typeof payload === "object" ? payload : {}) as { code?: unknown; message?: unknown; error?: unknown };
    const message = typeof body.message === "string" ? body.message : typeof body.error === "string" ? body.error : response.status === 401 ? "Sign in again to continue." : "Setup is unavailable right now. Try again in a moment.";
    return { ok: false, status: response.status, code: typeof body.code === "string" ? body.code : `HTTP_${response.status}`, message };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return { ok: false, status: 0, code: "ABORTED", message: "" };
    if (error instanceof ReadTimeoutError) return { ok: false, status: 0, code: "TIMEOUT", message: error.message };
    return { ok: false, status: 0, code: "OFFLINE", message: NO_ANSWER[kind] };
  }
}

/**
 * Unsent typing and request keys live in this tab's session storage under the account the server named, so another
 * account signing in here never sees or reuses them. A request key belongs to one exact request body: retrying the
 * same body reuses the key, so a lost answer is replayed by the server instead of creating a second copy; any edit
 * gets a new key.
 */
const PREFIX = "terroir:pilot-setup:";
const keyStore = (account: string) => `${PREFIX}${account}:keys:v1`;
const draftName = (account: string, slot: string) => `${PREFIX}${account}:draft:${slot}`;
type KeyRecord = Record<string, { key: string; body: string }>;

function readKeys(account: string): KeyRecord {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(keyStore(account)) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as KeyRecord : {};
  } catch { return {}; }
}

export function requestKeyFor(account: string, slot: string, body: unknown): string {
  const text = JSON.stringify(body);
  const keys = readKeys(account);
  const existing = keys[slot];
  if (existing && existing.body === text && typeof existing.key === "string") return existing.key;
  const key = crypto.randomUUID();
  try { sessionStorage.setItem(keyStore(account), JSON.stringify({ ...keys, [slot]: { key, body: text } })); } catch { /* The key still covers this attempt. */ }
  return key;
}

/** Ends the key kept for this place. With `sentKey`, only if it is still that one: a newer request may have taken the place. */
export function finishRequestKey(account: string, slot: string, sentKey?: string): void {
  const keys = readKeys(account);
  if (sentKey !== undefined && keys[slot]?.key !== sentKey) return;
  delete keys[slot];
  try {
    if (Object.keys(keys).length === 0) sessionStorage.removeItem(keyStore(account));
    else sessionStorage.setItem(keyStore(account), JSON.stringify(keys));
  } catch { /* Nothing to keep. */ }
}

/**
 * After an answer: a refusal the server gave for this request ends its key, so the same body is sent fresh next time
 * (a stored answer is never given back once access is lost). The key stays only when the outcome is unknown:
 * no answer, a sign-in answer (the route checks the session again after the work, so the change may be saved),
 * a timeout, a busy or failed server, or an answer the page could not read.
 */
export function settleRequestKey(account: string, slot: string, sent: Sent<unknown>, sentKey?: string): void {
  if (outcomeUnknown(sent)) return;
  finishRequestKey(account, slot, sentKey);
}

/** Whether the change may or may not have been saved: the answer neither confirms nor refuses it. */
export function outcomeUnknown(sent: Sent<unknown>): boolean {
  return !sent.ok && (sent.status === 0 || sent.status === 401 || sent.status === 408 || sent.status === 429 || sent.status >= 500);
}

export function readDraft(account: string, slot: string): string | null {
  try { return sessionStorage.getItem(draftName(account, slot)); } catch { return null; }
}

export function saveDraft(account: string, slot: string, value: string | null): void {
  try {
    if (value === null || value === "") sessionStorage.removeItem(draftName(account, slot));
    else sessionStorage.setItem(draftName(account, slot), value);
  } catch { /* The draft stays on screen for this visit. */ }
}

/**
 * Removes stored setup typing and keys. With an account, only that account's are kept: what another account left in
 * this tab (or an older unscoped entry) is removed before anything is shown. A save an earlier version of the venue
 * settings page kept under `pending` goes too: nothing reads it now.
 */
export function clearSetupStorage(keepAccount?: string): void {
  const keep = keepAccount === undefined ? null : `${PREFIX}${keepAccount}:`;
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const name = sessionStorage.key(index);
      if (name?.startsWith(PREFIX) && (keep === null || !name.startsWith(keep) || name.startsWith(`${keep}pending:`))) sessionStorage.removeItem(name);
    }
  } catch { /* Storage is optional. */ }
}

/** The place among the drafts for what a person writes to somebody else, with the messages that wait to be sent. */
export const INBOX_SLOT = "inbox:v1";
/**
 * Removes that of every account. The server has said that nobody is signed in, and a tab can't tell a sign-out in another one from a
 * sign-in that ran out. Setup typing stays for the same person. Private messages don't.
 */
export function clearInboxDrafts(): void {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const name = sessionStorage.key(index);
      if (name?.startsWith(PREFIX) && name.endsWith(`:draft:${INBOX_SLOT}`)) sessionStorage.removeItem(name);
    }
  } catch { /* Storage is optional. */ }
}

/**
 * Counts session events. `checks` grows on every one (a return to the tab only re-reads); `changes` grows only on a
 * real session change, which also clears stored drafts so another account never inherits them.
 */
export function useSessionRevision(): { checks: number; changes: number } {
  const [revision, setRevision] = useState({ checks: 0, changes: 0 });
  useEffect(() => {
    const changed = (event: Event) => {
      const real = !isPilotVisibilityCheck(event);
      if (real) clearSetupStorage();
      setRevision((value) => ({ checks: value.checks + 1, changes: value.changes + (real ? 1 : 0) }));
    };
    window.addEventListener("terroir:session-changed", changed);
    return () => window.removeEventListener("terroir:session-changed", changed);
  }, []);
  return revision;
}

/**
 * Late answers: call the returned function just before sending, and act on the answer only while the check it gives
 * back is still true. It turns false on a real session change or when the form leaves the page, so an answer meant
 * for the previous account never touches the next one's screen, typing or request keys.
 */
export function useAnswerGuard(): () => () => boolean {
  const epoch = useRef(0);
  useEffect(() => {
    const counter = epoch;
    const changed = (event: Event) => { if (!isPilotVisibilityCheck(event)) counter.current += 1; };
    window.addEventListener("terroir:session-changed", changed);
    return () => {
      window.removeEventListener("terroir:session-changed", changed);
      counter.current += 1;
    };
  }, []);
  return useCallback(() => {
    const at = epoch.current;
    return () => epoch.current === at;
  }, []);
}

/**
 * Holds the page while unsaved typing or a send is in progress, the same way other pilot drafts do. A form whose
 * typing is kept in this tab passes `hold`: it is asked on each in-app link, and says why when it answers true.
 * Signing out clears what the tab keeps, so that is always held; the sign-out button says why itself.
 */
export function useLeaveGuard(dirty: boolean, hold?: (event: Event) => boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: Event) => {
      const signingOut = event instanceof CustomEvent && event.detail?.destination === "sign-out";
      if (signingOut || !hold || hold(event)) event.preventDefault();
    };
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("terroir:workspace-navigation", guard);
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("terroir:workspace-navigation", guard);
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty, hold]);
}

/**
 * `useLeaveGuard` for typing that only this page holds. A tab or link that is turned away says why, in a line the
 * form draws where it likes (or nothing, while nothing is held), so the page never just refuses. `words` are for the
 * form as it is now, and stay so while the line is shown. `wayOn` is an address that is let through all the same: the
 * page keeps the typing for the way back.
 */
export function useLeaveGuardWithWords(dirty: boolean, words: string, wayOn: string | null = null): ReactNode {
  const { reason, show } = useHeldReason();
  const [refused, setRefused] = useState(false);
  if (!dirty && refused) setRefused(false);
  // Another form on the page may have turned the same tab away and said why. One reason at a time, so neither scrolls the other off.
  const hold = useCallback((event: Event) => {
    if (wayOn !== null && event instanceof CustomEvent && event.detail?.destination === wayOn) return false;
    if (!event.defaultPrevented) { setRefused(true); show(); }
    return true;
  }, [show, wayOn]);
  useLeaveGuard(dirty, hold);
  return refused && dirty ? createElement("p", { ref: reason, role: "alert", className: "text-control text-risk-ink" }, words) : null;
}

/**
 * For the words that say why leaving was held: put `reason` on them and call `show` with each refusal. They come into
 * view once they are drawn, out of a folded section too. An account check can hide the page, and scrolling to hidden
 * words does nothing, so that waits until they can be seen.
 */
export function useHeldReason() {
  const reason = useRef<HTMLParagraphElement>(null), due = useRef(false);
  const [, setRefusals] = useState(0);
  useEffect(() => {
    if (!due.current || !reason.current || reason.current.closest("[hidden]")) return;
    due.current = false;
    const folded = reason.current.closest("details");
    if (folded) folded.open = true;
    reason.current.scrollIntoView?.({ block: "nearest" });
  });
  return { reason, show: useCallback(() => { due.current = true; setRefusals((value) => value + 1); }, []) };
}

/**
 * Runs `clear` when the person asks to drop what they typed, which is when `cleared` grows. A form clears its own
 * fields and stays on the page, so a send on its way still holds it and still gets its answer.
 */
export function useOnClear(cleared: number, clear: () => void): void {
  const seen = useRef(cleared);
  useEffect(() => {
    if (seen.current === cleared) return;
    seen.current = cleared;
    clear();
  });
}

/** One place name per line; blank lines are ignored. */
export function placeLines(text: string): string[] {
  return text.split(/\r\n|\n|\r/).map((line) => line.trim()).filter((line) => line !== "");
}

/** The restaurant and venue the address names now. A page starts over when it changes, so it never keeps showing the last one. Whether the person owns them is checked against the server. */
export function useLinkedPlace(): { businessId: string | null; venueId: string | null } {
  const params = useSearchParams();
  return { businessId: params?.get("businessId")?.toLowerCase() || null, venueId: params?.get("venueId")?.toLowerCase() || null };
}
