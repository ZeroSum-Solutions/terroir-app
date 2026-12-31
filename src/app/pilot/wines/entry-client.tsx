"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { kindOf } from "@/domains/pilot/wines/guide/guide";
import type { CatalogEntry, Vintage, WineEntry } from "@/domains/pilot/wines/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";
import { mayPass } from "../setup/held-screen";
import { CARD, PRIMARY_LINK, useSessionRevision, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { EntryAdd } from "./entry-add";
import { CatalogFacts, CatalogStars, EntryVintages } from "./entry-facts";
import { findAddress, isAskable } from "./find-address";
import { Head, summaryOf } from "./wine-client";
import { Facts, Source } from "./wine-facts";
import { WineBackground, WineTaste } from "./wine-guide";
import { StyleBottle } from "./wine-photo";
import { entryAddress, isFinal, readEntry, signInTo, wineAddress } from "./wines-api";

const ME = "/pilot/people/me";
/** `session` is the session change it was read in: after another one, it is not known who is here. */
type Shown = { entry: WineEntry; accountId: string | null; session: number };

/**
 * A wine that a catalog lists and that nobody made a page of. It says what the catalog knows, the same for everyone. What members
 * add, such as a review or a price, needs a page, which one of them makes here. A null `of` is a broken link.
 */
export function EntryClient({ of, vintage }: { of: CatalogEntry | null; vintage: Vintage | null }) {
  const router = useRouter(), { changes } = useSessionRevision();
  const [shown, setShown] = useState<Shown | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [again, setAgain] = useState(0);
  const readAgain = () => setAgain((value) => value + 1);
  useRetryOnReconnect(refused !== null && mayPass(refused), readAgain);
  const catalog = of?.catalog, entryId = of?.entryId;

  useEffect(() => {
    if (catalog === undefined || entryId === undefined) return;
    const controller = new AbortController(), started = sessionCount();
    void readEntry({ catalog, entryId }, controller.signal).then((sent) => {
      if (controller.signal.aborted || started !== sessionCount()) return;
      if (!sent.ok) return setRefused(askForAge(sent.code, router) ? null : sent);
      const { accountId, body } = sent.data;
      if (accountId !== null && !confirmAccount(accountId)) return;
      setRefused(null);
      // Somebody made a page of it, which holds all of this and what members added.
      if (body.wineId !== null) return router.replace(wineAddress({ wineId: body.wineId, editionId: null }), { scroll: false });
      setShown({ entry: body, accountId, session: changes });
    });
    return () => controller.abort();
  }, [catalog, entryId, changes, again, router]);

  if (of === null || refused?.code === "WINES_NOT_FOUND") return (
    <>
      <Head name="Wine" />
      <section className={CARD}>
        <h2 className="font-serif text-subheading">We can&apos;t find that wine</h2>
        <p role="status" className="mt-xs text-control text-ink-soft">The link may be wrong, or the wine left the catalog.</p>
      </section>
    </>
  );
  if (shown === null) return (
    <>
      <Head name="Wine" />
      {refused ? (
        <div className="grid justify-items-start gap-sm">
          <p role="alert" className="text-control text-risk-ink">{refused.message}</p>
          {refused.code === "PEOPLE_AGE_NEEDED" ? <Link href={ME} onClick={guarded(ME)} className={PRIMARY_LINK}>Answer on Your profile</Link>
            : isFinal(refused) ? null : <PressButton onClick={readAgain}>Try again</PressButton>}
        </div>
      ) : <p role="status" className="text-control text-ink-soft">Loading…</p>}
    </>
  );

  const { entry, accountId, session } = shown, kind = kindOf(entry.facts), chosen = entry.vintages.find((one) => one.vintage === vintage) ?? null;
  const address = entryAddress(entry.entry, chosen?.vintage ?? null), byProducer = { text: entry.producer };
  return (
    <>
      <Head name={entry.name} producer={entry.producer} photo={kind.style ? <StyleBottle style={kind.style} id={entry.entry.entryId} className="h-52 w-auto sm:h-72" eager /> : null}>
        <p className="wrap-anywhere">{summaryOf(kind)}</p>
        <CatalogStars rating={entry.catalog.rating} origin={entry.origin} />
        <div className="mt-sm"><Source origin={entry.origin} /></div>
      </Head>
      <div className="grid gap-lg text-control">
        {vintage !== null && chosen === null ? <p role="status" className="text-ink-soft">The catalog doesn&apos;t list the vintage in that link, so this shows the wine as a whole.</p> : null}
        <EntryVintages entry={entry} chosen={chosen} />
        <WineTaste kind={kind} listed={{ dishes: entry.catalog.dishes, by: entry.origin.name }} />
        <Facts facts={entry.facts} pageOrigin={entry.origin} />
        <CatalogFacts entry={entry} />
        <WineBackground kind={kind} vintage={chosen?.vintage ?? null} />
        {isAskable(byProducer) ? <Link href={findAddress(byProducer)} onClick={guarded(findAddress(byProducer))} className={`${SECONDARY_LINK} justify-self-start`}>More from {entry.producer}</Link> : null}
        <section className={CARD} aria-labelledby="wine-members">
          <h2 id="wine-members" className="font-serif text-subheading">Have you tried it?</h2>
          <p className="mb-md mt-xs">No member has added this wine yet. Add it, and everyone can rate it, review it and say what they paid.</p>
          {session !== changes ? refused
            ? <div className="grid justify-items-start gap-sm"><p role="alert" className="text-risk-ink">{refused.message}</p>{isFinal(refused) ? null : <PressButton onClick={readAgain}>Try again</PressButton>}</div>
            : <p role="status" className="text-ink-soft">Checking who is signed in…</p>
            : accountId === null ? <a href={signInTo(address)} className={PRIMARY_LINK}>Sign in to add it</a>
              : <EntryAdd key={accountId} accountId={accountId} entry={entry.entry} vintage={chosen?.vintage ?? null} page={address} onSomeoneElse={readAgain} />}
        </section>
      </div>
    </>
  );
}
