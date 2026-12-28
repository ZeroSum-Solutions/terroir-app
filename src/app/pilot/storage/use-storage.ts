"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { StorageCommand, StorageQuery, StorageRead, StorageResult } from "@/domains/pilot/storage/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { recheckAccount } from "@/lib/pilot/page-account";

import { useAnswerGuard } from "../setup/setup-api";
import { readStorage, sendStorage, UNKNOWN, type Refused, type Sent } from "./storage-api";

/** The account and the personal cellar that a page is about. `check` grows each time the server has named them again. */
export type Cellar = { accountId: string; tenantId: string; check: number };
/** What the server says when it is no longer sure who is here. */
const doubted = (code: string) => code === ACCOUNT_CHANGED || code === "SETUP_AUTH_REQUIRED";
/** Gets each answer to a read. When the server doubts who is here, the page asks that once, and not again until a read is answered. */
export function useDoubt(): (sent: Sent<unknown>) => void {
  const asked = useRef(false);
  return useCallback((sent) => {
    const unsure = !sent.ok && doubted(sent.code);
    if (unsure && !asked.current) recheckAccount();
    asked.current = unsure;
  }, []);
}

/**
 * One read, asked again when `check` changes and with `reload`. After no answer the old one stays, beside words that say so. After
 * a refusal it goes. `stale` is true from a `reload` until a read that began after it is answered: what is saved can be something
 * else than the page shows. `old` is true from a return to the tab until the read that it starts is answered.
 */
export function useStorageRead<Q extends StorageQuery>(query: Q, { accountId, check }: Cellar) {
  type Held = { asked: string; value: StorageRead<Q["view"]> | null; refused: Refused | null; /** The `again` and the `check` that the value is from. */ at: number; from: number };
  const asked = JSON.stringify(query);
  const [held, setHeld] = useState<Held>({ asked, value: null, refused: null, at: 0, from: check });
  const [again, setAgain] = useState(0);
  const doubt = useDoubt();

  useEffect(() => {
    const stop = new AbortController();
    void readStorage(JSON.parse(asked) as Q, accountId, stop.signal).then((sent) => {
      if (stop.signal.aborted) return;
      setHeld((last) => sent.ok ? { asked, value: sent.value, refused: null, at: again, from: check }
        : { asked, value: sent.code === "unknown" && last.asked === asked ? last.value : null, refused: sent, at: last.at, from: last.from });
      doubt(sent);
    }, () => undefined);
    return () => stop.abort();
  }, [asked, accountId, check, again, doubt]);

  const reload = useCallback(() => { setHeld((last) => ({ ...last, refused: null })); setAgain((value) => value + 1); }, []);
  const { value, refused } = held.asked === asked ? held : { value: null, refused: null };
  return { value, refused, stale: value !== null && held.at < again, old: value !== null && held.from !== check, reload };
}

/** These are said before the server looks whether it has done the command already, so they say nothing about the time before. */
const saysNothing = (code: string) => !/^(STORAGE|PEOPLE|SAFETY|MEDIA)_/.test(code) || code === "STORAGE_CELLAR_CLOSED" || code === "STORAGE_REQUEST_INVALID";
/**
 * Sends one command at a time. A command keeps its key until it is carried out, so sending the same again does it once.
 * `unsure` is true while the last one may or may not have been saved: a page must not let the person send another one then,
 * only `resend` exactly the same. An answer that comes after the person left the page, or for somebody else, does nothing.
 */
export function useStorageCommand({ accountId, tenantId }: Cellar) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Refused | null>(null);
  const kept = useRef<{ command: StorageCommand; operationKey: string; /** It may have been carried out already. */ unclear: boolean } | null>(null);
  const sending = useRef(false);
  const guard = useAnswerGuard();

  async function send(command: StorageCommand): Promise<StorageResult | null> {
    // A second press can come before the button is drawn as busy.
    if (sending.current) return null;
    const before = JSON.stringify(kept.current?.command) === JSON.stringify(command) ? kept.current : null;
    const { operationKey, unclear } = kept.current = before ?? { command, operationKey: crypto.randomUUID(), unclear: false };
    sending.current = true;
    setBusy(true);
    setProblem(null);
    const still = guard();
    const sent = await sendStorage({ version: 1, accountId, tenantId, operationKey, command });
    sending.current = false;
    if (!still()) return null;
    setBusy(false);
    if (sent.ok) {
      kept.current = null;
      return sent.value;
    }
    const open = sent.code === "unknown" || (unclear && saysNothing(sent.code));
    kept.current = { command, operationKey, unclear: open };
    setProblem(open ? UNKNOWN : sent);
    if (doubted(sent.code)) recheckAccount();
    return null;
  }

  return {
    send, busy, problem, unsure: problem?.code === "unknown",
    resend: async () => (kept.current ? send(kept.current.command) : null),
    /** What may or may not have been saved. */
    unclear: () => (kept.current?.unclear ? kept.current.command : null),
    /** For when the page reads what is saved. After that, the same command again is a new one. */
    clear: () => { kept.current = null; setProblem(null); },
  };
}
export type Command = ReturnType<typeof useStorageCommand>;

type Place = StorageRead<"places">["rows"][number];
/**
 * Every place of the cellar, page after page. Null until all are there. After no answer the ones from before stay, beside `problem`.
 * After a refusal they go, because the person may not see them any more.
 */
export function usePlaces({ accountId, tenantId, check }: Cellar) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [problem, setProblem] = useState<Refused | null>(null);
  const [again, setAgain] = useState(0);
  const doubt = useDoubt();

  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      let [rows, after]: [Place[], string | null] = [[], null];
      do {
        const sent: Sent<StorageRead<"places">> = await readStorage({ view: "places", tenantId, ...(after === null ? {} : { after }) }, accountId, stop.signal);
        if (stop.signal.aborted) return;
        doubt(sent);
        if (!sent.ok) {
          if (sent.code !== "unknown") setPlaces(null);
          return setProblem(sent);
        }
        [rows, after] = [[...rows, ...sent.value.rows], sent.value.next];
      } while (after !== null);
      setPlaces(rows);
      setProblem(null);
    })().catch(() => undefined);
    return () => stop.abort();
  }, [accountId, tenantId, check, again, doubt]);

  return { places, problem, reload: () => { setProblem(null); setAgain((value) => value + 1); } };
}
