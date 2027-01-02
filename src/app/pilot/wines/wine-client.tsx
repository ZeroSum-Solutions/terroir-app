"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { kindOf, type WineKind } from "@/domains/pilot/wines/guide/guide";
import { WINE_STYLES, type WinesRead } from "@/domains/pilot/wines/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";
import { ReportButton } from "../safety/report-button";
import styles from "../service/pilot-flow.module.css";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "../setup/held-screen";
import { CARD, PRIMARY_LINK, useSessionRevision, type Refused } from "../setup/setup-api";
import { useSheetsAside } from "../setup/use-sheets-aside";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { WinePanels } from "../shell/wine-panels";
import { AddVintage } from "./add-vintage";
import { CheckPage } from "./check-page";
import { checkAddress } from "./find-address";
import { OwnWines } from "./own-wines";
import { SameWine } from "./same-wine";
import { Facts, Source, Vintages } from "./wine-facts";
import { WineBackground, WineTaste } from "./wine-guide";
import { StyleBottle } from "./wine-photo";
import { TotalsLine, useTotals } from "./wine-totals";
import { NOT_READY, readWine, signInTo, wineAddress } from "./wines-api";

const ME = "/pilot/people/me";

/** The page, the vintage it was asked for, and who it was read for. `check` is the latest check that named them, also after one that failed. `session` is the session change it was read in: after another one, it is not known who is here. */
type Shown = { page: WinesRead<"wine">; edition: string | null; accountId: string | null; confirmed: Confirmed; check: number; session: number };

/**
 * One wine's page, for a visitor too. Its facts are the same for everyone and stay on screen while the page asks again who is
 * here. What is the reader's own is hidden until the same account is confirmed. A null `id` is a broken link, and `brokenEdition` one that
 * names a vintage in no way we know. `check`: a moderator came to check this page, or one that is part of it now.
 */
export function WineClient({ id, edition, brokenEdition = false, check = null }: { id: string | null; edition: string | null; brokenEdition?: boolean; check?: "yes" | "merged" | null }) {
  const { checks, changes } = useSessionRevision();
  const [shown, setShown] = useState<Shown | null>(null);
  const [refused, setRefused] = useState<(Refused & { check: number }) | null>(null);
  const [again, setAgain] = useState(0);
  const router = useRouter();
  const readAgain = () => setAgain((value) => value + 1);
  useRetryOnReconnect(refused !== null && mayPass(refused), readAgain);

  useEffect(() => {
    if (id === null) return;
    const controller = new AbortController(), started = sessionCount();
    void readWine(id, edition, controller.signal).then((sent) => {
      // A session change counts at once, and aborts this read only when the page draws again.
      if (controller.signal.aborted || started !== sessionCount()) return;
      if (sent.ok) {
        const { accountId, body } = sent.data;
        // Someone else than before starts the page over, and it asks again.
        if (accountId !== null && !confirmAccount(accountId)) return;
        setShown({ page: body, edition, accountId, confirmed: confirmedAt(checks), check: checks, session: changes });
        setRefused(null);
        // An old id answers the page or the vintage that it became part of.
        if (body.wineId !== id || (body.editionId !== null && body.editionId !== edition)) router.replace(check !== null && body.wineId !== id ? checkAddress(body.wineId, true) : wineAddress(body), { scroll: false });
        return;
      }
      // A fault keeps the facts on screen, and says so. A refusal ends the page. Before the age answer the age page opens, and it comes back here.
      if (mayPass(sent) && sent.code !== NOT_READY) setShown((before) => before && { ...before, confirmed: before.confirmed.checked === checks ? before.confirmed : failedAt(checks, sent.message) });
      else setShown(null);
      setRefused(askForAge(sent.code, router) ? null : { ...sent, check: checks });
    });
    return () => controller.abort();
  }, [id, edition, check, checks, changes, again, router]);

  const totals = useTotals(shown === null ? [] : [shown.page.wineId], shown?.accountId ?? null);
  // After a session change nothing that was confirmed before counts, and only the newest failure says why it takes long.
  const held = shown === null ? null : shown.session === changes ? heldBy(shown.confirmed, checks) : { message: refused?.check === checks ? refused.message : null };
  const content = useSheetsAside(held);

  if (id === null || refused?.code === "WINES_NOT_FOUND") return (
    <>
      <Head name="Wine" />
      <section className={CARD}>
        <h2 className="font-serif text-subheading">We can&apos;t find that wine</h2>
        <p role="status" className="mt-xs text-control text-ink-soft">The link may be wrong, or the page was removed.</p>
      </section>
    </>
  );
  const failed = refused ? (
    <div className="grid justify-items-start gap-sm">
      <p role="alert" className="text-control text-risk-ink">{refused.message}</p>
      {refused.code === NOT_READY ? null
        : refused.code === "PEOPLE_AGE_NEEDED" ? <Link href={ME} onClick={guarded(ME)} className={PRIMARY_LINK}>Answer on Your profile</Link>
          : <PressButton onClick={readAgain}>Try again</PressButton>}
    </div>
  ) : null;
  // While the page asks again who is here, the failure from before says nothing.
  if (!shown) return <><Head name="Wine" />{(refused?.check === checks ? failed : null) ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;

  const { page, accountId } = shown;
  const chosen = page.vintages.find(({ editionId }) => editionId === edition) ?? null, kind = kindOf(page.facts);
  const isMerged = check === "merged" || page.wineId !== id;
  const summary = summaryOf(kind), address = wineAddress({ wineId: page.wineId, editionId: chosen?.editionId ?? null });
  return (
    <>
      <Head name={page.name} producer={page.producer} photo={kind.style ? <StyleBottle style={kind.style} id={page.wineId} className="h-52 w-auto sm:h-72" eager /> : null}>
        {summary ? <p className="wrap-anywhere">{summary}</p> : null}
        <div className="mt-xs text-control empty:hidden"><TotalsLine totals={totals.get(page.wineId)} /></div>
        <div className="mt-sm"><Source origin={page.origin} /></div>
      </Head>
      <div ref={content} tabIndex={-1} className="grid gap-lg text-control outline-none">
        {held ? null : failed}
        {brokenEdition || (edition !== null && edition === shown.edition && chosen === null && page.editionId === null) ? <p role="status" className="text-ink-soft">This page doesn&apos;t list the vintage in that link, so it shows the wine as a whole.</p> : null}
        <Vintages wineId={page.wineId} vintages={page.vintages} chosen={chosen} pageOrigin={page.origin}>
          {accountId === null || shown.session !== changes ? null
            : <AddVintage key={`${page.wineId} ${accountId}`} accountId={accountId} wineId={page.wineId} vintages={page.vintages} page={address} />}
        </Vintages>
        <WineTaste kind={kind} />
        <Facts facts={page.facts} pageOrigin={page.origin} />
        {/* Another session has nothing of the one before it, so its parts go instead of being hidden. */}
        <HeldScreen held={held} onRetry={readAgain}>
          {shown.session !== changes ? null : (
            <div className="grid gap-lg">
              {check === null || accountId === null ? null
                : <CheckPage key={`check ${page.wineId} ${accountId}`} wine={page} accountId={accountId} isMerged={isMerged} onSaved={readAgain} />}
              {accountId === null
                ? (
                  <div className="grid justify-items-start gap-sm">
                    <p>Do you have this wine? Sign in to link yours to this page, or to add a vintage that is missing.</p>
                    <a href={signInTo(check === null ? address : checkAddress(page.wineId, isMerged))} className={PRIMARY_LINK}>Sign in</a>
                  </div>
                )
                : <OwnWines key={`${page.wineId} ${accountId}`} wineId={page.wineId} accountId={accountId} check={shown.check} />}
              <WinePanels wineId={page.wineId} editionId={chosen?.editionId ?? null} accountId={accountId} />
              {accountId === null ? null : <SameWine key={`same ${page.wineId} ${accountId}`} wine={page} accountId={accountId} page={address} />}
              <div className="flex flex-wrap gap-sm empty:hidden"><ReportButton item={{ kind: "wine_page", id: page.wineId }} accountId={accountId} /></div>
            </div>
          )}
        </HeldScreen>
        <WineBackground kind={kind} vintage={chosen?.vintage ?? null} />
      </div>
    </>
  );
}

/** The style, the place and the first grapes, on one line. */
export const summaryOf = (kind: WineKind) =>
  [kind.style && WINE_STYLES[kind.style], [kind.region, kind.country].filter(Boolean).join(", "), kind.grapes.slice(0, 3).join(", ")].filter(Boolean).join(" · ");

export function Head({ name, producer, photo, children }: { name: string; producer?: string; /** Stands for the style of the wine. */ photo?: ReactNode; children?: ReactNode }) {
  const words = (
    <div className="min-w-0">
      {producer ? <p className="mb-xs font-medium wrap-anywhere">{producer}</p> : null}
      <h1 className={`font-serif wrap-break-word hyphens-auto ${photo ? "text-[clamp(30px,8.5vw,56px)]!" : ""}`}>{name}</h1>
      {children}
    </div>
  );
  return (
    <header className={styles.pageHead}>
      {photo ? <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-md">{words}{photo}</div> : words}
    </header>
  );
}
