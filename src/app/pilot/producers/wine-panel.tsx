"use client";

import { useEffect, useState } from "react";

import type { ProducerCard } from "@/domains/pilot/producers/port";
import { CARD } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { ProducerRow } from "./producer-list";
import { readProducers } from "./producers-api";

type Shown = { pages: ProducerCard[]; /** What the only producer says about itself. */ about: string | null };

/** The producer pages that this wine names, and the story of the producer when there is one. Without an answer the wine page is complete as it is. */
export function WinePanel({ wineId }: WinePanelProps) {
  const [{ pages, about }, setShown] = useState<Shown>({ pages: [], about: null });
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      const sent = await readProducers({ view: "of_wine", id: wineId }, stop.signal);
      if (stop.signal.aborted) return;
      const found = sent.ok ? sent.value.pages : [];
      setShown({ pages: found, about: null });
      // Two producers can share a name, and then nobody knows whose story it is.
      if (found.length !== 1) return;
      const page = await readProducers({ view: "page", id: found[0].pageId }, stop.signal);
      if (!stop.signal.aborted && page.ok && !page.value.me?.hiddenFor) setShown({ pages: found, about: page.value.page.about });
    })().catch(() => undefined);
    return () => stop.abort();
  }, [wineId]);
  if (pages.length === 0) return null;
  return (
    <section aria-labelledby="wine-producer" className={CARD}>
      <h2 id="wine-producer" className="font-serif text-subheading">{about ? "The producer’s story" : pages.length === 1 ? "Producer with this name" : "Producers with this name"}</h2>
      {about ? <p className="mt-sm line-clamp-6 text-control whitespace-pre-line wrap-anywhere">{about}</p> : null}
      <ul className="mt-sm divide-y divide-rule">{pages.map((card) => <li key={card.pageId}><ProducerRow card={card} /></li>)}</ul>
    </section>
  );
}
