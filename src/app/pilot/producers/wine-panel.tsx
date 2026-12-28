"use client";

import { useEffect, useState } from "react";

import type { ProducerCard } from "@/domains/pilot/producers/port";
import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ProducerRow } from "./producer-list";
import { readProducers } from "./producers-api";

/** The producer pages that this wine names. Without one, or without an answer, the wine page is complete as it is. */
export function WinePanel({ wineId }: WinePanelProps) {
  const [pages, setPages] = useState<ProducerCard[]>([]);
  useEffect(() => {
    const stop = new AbortController();
    void readProducers({ view: "of_wine", id: wineId }, stop.signal).then((sent) => {
      if (!stop.signal.aborted) setPages(sent.ok ? sent.value.pages : []);
    }, () => undefined);
    return () => stop.abort();
  }, [wineId]);
  if (pages.length === 0) return null;
  return (
    <section aria-labelledby="wine-producer" className={CARD}>
      <h2 id="wine-producer" className="font-serif text-subheading">{pages.length === 1 ? "Producer with this name" : "Producers with this name"}</h2>
      <ul className="mt-sm divide-y divide-rule">{pages.map((card) => <li key={card.pageId}><ProducerRow card={card} /></li>)}</ul>
    </section>
  );
}
