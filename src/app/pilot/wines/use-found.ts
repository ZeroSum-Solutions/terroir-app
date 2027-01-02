"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";

import { askForAge } from "@/lib/pilot/age-visit";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";
import type { FoundWine, WinesRead } from "@/domains/pilot/wines/port";
import { mayPass } from "../setup/held-screen";
import { useSessionRevision, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { openPages } from "../story/open-pages";
import { findAddress, type Asked } from "./find-address";
import { readChoices, readFound } from "./wines-api";

type Read = { stamp: string; /** Who the answer was for, null for a visitor. */ accountId: string | null; wines: FoundWine[]; /** How many parts these are. */ parts: number; next: string | null; /** There is a catalog to look through, which takes words. */ hasCatalog: boolean };
/** A page and an entry of a catalog each have ids of their own. */
export const keyOf = (wine: FoundWine) => wine.from === "page" ? wine.wineId : `${wine.entry.catalog}-${wine.entry.entryId}`;
/** `cursor` is null for the first part of a list. `again` grows with each new try. */
type Place = { stamp: string; cursor: string | null; again: number };

/**
 * The wines that `asked` finds, part by part. They are the same for everyone, so a return to the tab doesn't ask again: nobody
 * loses the parts they opened. Another sign-in does, because the age answer behind the list may be another. `pagesOnly` leaves out
 * the wines that only a catalog lists. `keptAt` is the address of a page that is this list: after the browser's Back or a reload as
 * many parts are opened again there, one after the other.
 */
export function useFound(asked: Asked, { pagesOnly = false, keptAt }: { pagesOnly?: boolean; keptAt?: string } = {}) {
  const { changes } = useSessionRevision();
  const router = useRouter();
  const stamp = `${changes} ${findAddress(asked)}`, opened = keptAt === undefined ? null : openPages("wines", keptAt);
  const [read, setRead] = useState<Read | null>(null);
  const [failed, setFailed] = useState<{ place: Place; refused: Refused } | null>(null);
  const [place, setPlace] = useState<Place>({ stamp, cursor: null, again: 0 });
  // Other wines begin at their top, also those that were here before: what was read of them is gone by then.
  if (place.stamp !== stamp) { setPlace({ stamp, cursor: null, again: 0 }); setRead(null); setFailed(null); }
  const { cursor, again } = place, list = read?.stamp === stamp ? read : null;

  const load = useEffectEvent((signal: AbortSignal) => {
    const started = sessionCount(), parts = cursor === null ? 1 : (list?.parts ?? 0) + 1;
    void readFound(pagesOnly ? { ...asked, from: "page" } : asked, cursor, signal).then((sent) => {
      if (signal.aborted || started !== sessionCount()) return;
      if (!sent.ok) {
        if (!askForAge(sent.code, router)) setFailed({ place: { stamp, cursor, again }, refused: sent });
        return;
      }
      if (sent.data.accountId !== null && !confirmAccount(sent.data.accountId)) return;
      const { wines, next, catalogs } = sent.data.body;
      setFailed(null);
      // A page added meanwhile can move a row, so one that is here already is not added twice.
      setRead((before) => {
        const kept = cursor === null || before?.stamp !== stamp ? [] : before.wines, had = new Set(kept.map(keyOf));
        return { stamp, accountId: sent.data.accountId, wines: [...kept, ...wines.filter((wine) => !had.has(keyOf(wine)))], parts, next, hasCatalog: catalogs.length > 0 };
      });
      // Whoever leaves before all are open again finds as many the next time.
      if (opened && next !== null && parts < opened.before()) setPlace({ stamp, cursor: next, again }); else opened?.keep(parts);
    });
  });
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [stamp, cursor, again]);

  const refused = failed?.place.stamp === stamp && failed.place.cursor === cursor && failed.place.again === again ? failed.refused : null;
  const retry = () => setPlace({ stamp, cursor, again: again + 1 });
  useRetryOnReconnect(refused !== null && mayPass(refused), retry);
  return {
    list, refused, retry,
    /** From the top, for the same wines. */
    restart: () => { opened?.keep(1); setPlace({ stamp, cursor: null, again: again + 1 }); },
    /** The next part is on its way. */
    isGoingOn: list !== null && refused === null && cursor !== null && cursor === list.next,
    more: () => { if (list?.next) setPlace({ stamp, cursor: list.next, again }); },
  };
}

/**
 * What there is to browse by. It only helps to choose, so without an answer the form works by its words and years alone. The regions
 * are those of one country, so another country has none before its own answer. Nothing stays after a change of the sign-in.
 */
export function useChoices(country: string): WinesRead<"choices"> | null {
  const { changes } = useSessionRevision();
  const [read, setRead] = useState<{ country: string; changes: number; choices: WinesRead<"choices"> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readChoices(country, controller.signal).then((sent) => { if (sent.ok && !controller.signal.aborted) setRead({ country, changes, choices: sent.data.body }); });
    return () => controller.abort();
  }, [country, changes]);
  if (read?.changes !== changes) return null;
  return read.country === country ? read.choices : { ...read.choices, regions: [] };
}
