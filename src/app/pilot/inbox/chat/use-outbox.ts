"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { SIGNED_OUT_EVENT } from "@/lib/pilot/navigation-events";
import { recheckAccount } from "@/lib/pilot/page-account";

import { useLeaveGuard } from "../../setup/setup-api";
import { sendInbox, type ResultOf } from "../inbox-api";
import { isOver, keepAgain, onKeptAgain } from "../signed-in";
import { useRecheckOnce } from "../use-inbox-list";
import {
  answered, asked, carryWords, doubt, EMPTY, emptyPlace, isFirst, keepOutbox, moveOutbox, onUnsentChange, openOutbox, outcomeOf, setOff, settled, toChange, withOutcome, type ChosenWine, type Outbox,
  type Outgoing, type Place, type SendCommand,
} from "./outbox";

/** How long to wait after the first, second and every later try without an answer. */
const AGAIN_AFTER_MS = [2_000, 5_000, 15_000, 30_000];
const ASK_WHO_MS = 60_000;

export type UseOutbox = {
  draft: string; wine?: ChosenWine; entries: Outgoing[]; /** The last try of the first one had no answer. */ isStuck: boolean;
  write: (draft: string) => void; /** Takes this wine for the draft, or none. */ choose: (wine: ChosenWine | null) => void;
  /** Sends what the person wrote, after whatever is still waiting. */ post: (command: SendCommand) => void;
  /** Tries the first one again now. */ tryNow: () => void; /** Leaves the first one to the person. */ stop: () => void;
  /** Leaves them all to the person, and waits for the answer to any that is on its way. */ rest: () => Promise<void>;
  /** Sends one that waits for the person's word. Its key is still good: a refusal keeps none. */ sendAgain: (operationKey: string) => void;
  /** Takes one out, and those behind it go on. */ takeOut: (operationKey: string) => void;
  /** Takes one back to the field, with those behind it. */ change: (operationKey: string) => void;
  /** Throws everything away. */ clear: () => void;
  /** Lets go of those that the page shows now. */ shown: (messageIds: readonly string[]) => void;
  /** Takes everything along to the page of another place. */ moveTo: (place: Place) => void;
  /** Takes along only the words, and a wine, that can't go out from here. */ carryTo: (place: Place) => void;
};

const staysInTheTab = () => false;
/**
 * Signing out and closing the tab throw away what waits to be sent, so both are held while a page says that something does. A
 * link is not: it loses nothing. A draft is held only where it is written, because the list says nothing of it.
 */
export const useKeptFromLoss = (waits: boolean) => useLeaveGuard(waits, staysInTheTab);

/** A first message that was left here without an answer is not sent by itself: the person may think otherwise by now. */
function reopen(accountId: string, place: Place): Outbox {
  const box = openOutbox(accountId, place);
  return isFirst(place) ? asked(box) : box;
}

/**
 * Messages on their way from one place. They go one at a time and in order. One without an answer is sent again by itself with
 * the same key, sooner when the connection is back, and one that was refused stops those behind it until the person decides.
 * Nothing goes out from a chat before this person has read it, and what waits in one that is `missing` is left to them: they may
 * have said no, or have a new profile since. `onSettled` hears of each message that arrived, and gets null for a refusal: things
 * are not as the page shows them then. `check` grows each time the server has named the account.
 */
export function useOutbox(accountId: string, place: Place, onSettled: (sent: ResultOf<SendCommand> | null) => void, chat: "unread" | "there" | "missing", check: unknown): UseOutbox {
  const [box, setBox] = useState(() => reopen(accountId, place));
  /** The key of the last one that got no answer. */
  const [stuck, setStuck] = useState<string | null>(null);
  const current = useRef(box);
  /** Where it is kept. Another place once the page is on its way there. */
  const where = useRef(place);
  /** The page as it is mounted now. What an earlier one started touches nothing any more. */
  const page = useRef<object | null>(null);
  const running = useRef(false);
  const stands = useRef(chat);
  const tries = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const told = useRef(onSettled);
  useEffect(() => { told.current = onSettled; });
  const recheck = useRecheckOnce();

  const change = useCallback((how: (box: Outbox) => Outbox) => {
    current.current = how(current.current);
    keepOutbox(accountId, where.current, current.current);
    setBox(current.current);
  }, [accountId]);
  // What was written while nobody was known to be here.
  useEffect(() => onKeptAgain(() => change((now) => now)), [change]);
  useEffect(() => keepAgain(), [check]);
  // That word may be wrong, and not every page reads again by itself. The server is asked once in a while only, because its answer can bring
  // the same word. One that comes too soon after is asked about later, if nothing has settled it by then.
  const askedAt = useRef(-Infinity);
  useEffect(() => {
    let later: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      clearTimeout(later);
      const rest = askedAt.current + ASK_WHO_MS - Date.now();
      if (rest > 0) return void (later = setTimeout(() => { if (isOver()) ask(); }, rest));
      askedAt.current = Date.now();
      recheckAccount();
    };
    window.addEventListener(SIGNED_OUT_EVENT, ask);
    return () => {
      clearTimeout(later);
      window.removeEventListener(SIGNED_OUT_EVENT, ask);
    };
  }, []);
  const mark = useCallback((operationKey: string, patch: Partial<Outgoing>) => change((now) => withOutcome(now, operationKey, patch)), [change]);
  const flush = useCallback(async () => {
    const waitsFirst = () => current.current.entries.find(({ sentAs }) => sentAs === null);
    const mine = page.current;
    if (mine === null || running.current) return;
    clearTimeout(timer.current);
    running.current = true;
    for (;;) {
      const first = waitsFirst();
      if (!first || first.refused !== null || stands.current !== "there") break;
      const { operationKey, command } = first;
      const wasTried = first.tried;
      if (!wasTried) mark(operationKey, { tried: true });
      const answer = sendInbox({ version: 1, accountId, operationKey, command });
      const isIn = setOff(operationKey, answer);
      const sent = await answer;
      isIn();
      const outcome = outcomeOf(sent, wasTried, command.to.kind);
      // Without a clear answer it stays in the tab's storage, and the next page sends it again with the same key.
      answered({ accountId, operationKey, command, sent, outcome });
      if (page.current !== mine) return;
      recheck(sent.ok ? null : sent.code);
      setStuck(outcome === null ? operationKey : null);
      // One that was thrown away meanwhile holds nothing up.
      if (outcome === null && waitsFirst()?.operationKey === operationKey) {
        timer.current = setTimeout(() => void flushLater.current(), AGAIN_AFTER_MS[Math.min(tries.current, AGAIN_AFTER_MS.length - 1)]);
        tries.current += 1;
        break;
      }
      tries.current = 0;
    }
    running.current = false;
  }, [accountId, mark, recheck]);
  const flushLater = useRef(flush);
  useEffect(() => { flushLater.current = flush; }, [flush]);

  // Every answer is heard here, also the one to a message that went off before its page was left and opened again.
  useEffect(() => onUnsentChange((answer) => {
    // Somebody else may have signed in since, on the page of the same person.
    if (answer?.accountId !== accountId) return;
    const { operationKey, command, sent, outcome } = answer;
    const isKept = current.current.entries.some((entry) => entry.operationKey === operationKey);
    // One that the person has taken out since has arrived all the same, and the page has to show it.
    const { to } = command;
    const first = to.kind === "member" ? `with=${to.memberId}` : to.kind === "page" ? `page=${to.pageId}` : null;
    const isFromHere = sent.ok && (where.current === `id=${sent.value.chatId}` || where.current === first);
    if (outcome !== null && isKept) mark(operationKey, outcome);
    if (outcome !== null && (isKept || isFromHere)) told.current(sent.ok ? sent.value : null);
    // What waits behind it can go now.
    if (outcome !== null) void flush();
  }), [accountId, mark, flush]);

  useEffect(() => {
    page.current = {};
    running.current = false;
    const now = () => void flush();
    queueMicrotask(now);
    window.addEventListener("online", now);
    return () => {
      page.current = null;
      clearTimeout(timer.current);
      window.removeEventListener("online", now);
    };
  }, [flush]);
  useEffect(() => {
    stands.current = chat;
    queueMicrotask(() => { if (chat === "missing") change(asked); else void flush(); });
  }, [chat, change, flush]);

  return {
    ...box, isStuck: stuck !== null && stuck === box.entries.find(({ sentAs }) => sentAs === null)?.operationKey,
    write: (draft) => change((now) => ({ ...now, draft })),
    choose: (wine) => change((now) => ({ ...now, wine: wine ?? undefined })),
    post: (command) => {
      change(({ wine, entries }) => ({ draft: "", entries: [...entries, { operationKey: crypto.randomUUID(), command, wineWords: command.wine ? wine?.words : undefined, tried: false, refused: null, sentAs: null }] }));
      void flush();
    },
    tryNow: () => void flush(),
    stop: () => {
      const first = current.current.entries.find(({ sentAs }) => sentAs === null);
      if (first) mark(first.operationKey, { refused: doubt() });
    },
    rest: async () => {
      change(asked);
      await settled();
    },
    sendAgain: (operationKey) => {
      mark(operationKey, { refused: null });
      void flush();
    },
    takeOut: (operationKey) => {
      change((now) => ({ ...now, entries: now.entries.filter((one) => one.operationKey !== operationKey) }));
      void flush();
    },
    change: (operationKey) => {
      const one = current.current.entries.find((entry) => entry.operationKey === operationKey);
      if (one) change((now) => toChange(now, one));
    },
    clear: () => {
      change(() => EMPTY);
      // The list may be open by now, when what this follows was answered late.
      emptyPlace(accountId, where.current);
    },
    shown: useCallback((messageIds) => {
      const isShown = ({ sentAs }: Outgoing) => sentAs !== null && messageIds.includes(sentAs);
      if (current.current.entries.some(isShown)) change((now) => ({ ...now, entries: now.entries.filter((one) => !isShown(one)) }));
    }, [change]),
    moveTo: useCallback((to) => {
      if (where.current === to) return;
      current.current = moveOutbox(accountId, where.current, to, current.current);
      where.current = to;
    }, [accountId]),
    carryTo: (to) => change((now) => carryWords(accountId, now, to)),
  };
}
