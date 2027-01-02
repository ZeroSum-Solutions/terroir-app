"use client";

import { useCallback, useEffect, useState } from "react";

import type { ProducerQuery, ProducerRead } from "@/domains/pilot/producers/port";
import { confirmedAt, failedAt, heldBy, type Confirmed } from "../setup/held-screen";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { readProducers, type Refused } from "./producers-api";
import { useAnswerFor } from "./use-answer-for";

type OwnView = "mine" | "team" | "page";

/**
 * One read for the signed-in person. It is asked again when `check` changes and by `refresh`, and what is there stays
 * meanwhile. No answer keeps it too. A refusal takes it away. An answer for somebody else is never shown.
 * `held`: nobody has said since the newest `check` that it may still be read. What is for a team alone is hidden then. It
 * says so also when there is nothing to hide, because `HeldScreen` hides what it has at each new check and shows it again by this.
 */
export function useOwnRead<V extends OwnView>(query: Extract<ProducerQuery, { view: V }>, accountId: string, check: number) {
  const [value, setValue] = useState<ProducerRead<V> | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [confirmed, setConfirmed] = useState<Confirmed>(() => confirmedAt(check));
  const [again, setAgain] = useState(0);
  const question = JSON.stringify(query);
  const answerFor = useAnswerFor(accountId);

  useEffect(() => {
    const stop = new AbortController();
    void readProducers(JSON.parse(question) as Extract<ProducerQuery, { view: V }>, stop.signal).then((read) => {
      if (stop.signal.aborted) return;
      const sent = answerFor(read);
      if (sent.ok) setValue(sent.value as ProducerRead<V>);
      else if (sent.code !== "unknown") setValue(null);
      setRefused(sent.ok ? null : sent);
      setConfirmed((before) => sent.ok || sent.code !== "unknown" ? confirmedAt(check) : before.checked === check ? before : failedAt(check, sent.words));
    }, () => undefined);
    return () => stop.abort();
  }, [question, answerFor, check, again]);

  const refresh = useCallback(() => setAgain((count) => count + 1), []);
  useRetryOnReconnect(refused?.code === "unknown", refresh);
  return { value, refused, refresh, held: heldBy(confirmed, check), /** Grows with each `refresh`, for lists beside this read. */ again };
}
