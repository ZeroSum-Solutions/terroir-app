"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { WinesRead } from "@/domains/pilot/wines/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { confirmAccount, sessionCount } from "@/lib/pilot/page-account";
import { ReportButton } from "../safety/report-button";
import styles from "../service/pilot-flow.module.css";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "../setup/held-screen";
import { CARD, PRIMARY_LINK, useSessionRevision, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { WinePanels } from "../shell/wine-panels";
import { OwnWines } from "./own-wines";
import { Facts, Source, Vintages } from "./wine-facts";
import { NOT_READY, readWine, signInTo, wineAddress } from "./wines-api";

/** The page and who it was read for. `session` is the session change it was read in: after another one, it is not known who is here. */
type Shown = { page: WinesRead<"wine">; accountId: string | null; confirmed: Confirmed; session: number };

/**
 * One wine's page, for a visitor too. Its facts are the same for everyone and stay on screen while the page asks again who is
 * here. What is the reader's own is hidden until the same account is confirmed. A null `id` is a broken link.
 */
export function WineClient({ id, edition }: { id: string | null; edition: string | null }) {
  const { checks, changes } = useSessionRevision();
  const [shown, setShown] = useState<Shown | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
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
        setShown({ page: body, accountId, confirmed: confirmedAt(checks), session: changes });
        setRefused(null);
        // An old id answers the page or the vintage that it became part of.
        if (body.wineId !== id || (body.editionId !== null && body.editionId !== edition)) router.replace(wineAddress(body), { scroll: false });
        return;
      }
      // A fault keeps the facts on screen, and says so. A refusal ends the page. Before the age answer the age page opens, and it comes back here.
      if (mayPass(sent) && sent.code !== NOT_READY) setShown((before) => before && { ...before, confirmed: before.confirmed.checked === checks ? before.confirmed : failedAt(checks, sent.message) });
      else setShown(null);
      setRefused(askForAge(sent.code, router) ? null : sent);
    });
    return () => controller.abort();
  }, [id, edition, checks, changes, again, router]);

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
      {refused.code === NOT_READY ? null : <PressButton onClick={readAgain}>Try again</PressButton>}
    </div>
  ) : null;
  if (!shown) return <><Head name="Wine" />{failed ?? <p role="status" className="text-control text-ink-soft">Loading…</p>}</>;

  const { page, accountId } = shown;
  const chosen = page.vintages.find(({ editionId }) => editionId === edition) ?? null;
  const held = shown.session === changes ? heldBy(shown.confirmed, checks) : { message: null };
  return (
    <>
      <Head name={page.name} producer={page.producer}>
        <div className="mt-sm"><Source origin={page.origin} /></div>
      </Head>
      <div className="grid gap-lg text-control">
        {held?.message ? null : failed}
        {edition !== null && chosen === null && page.editionId === null ? <p role="status" className="text-ink-soft">This page doesn&apos;t list the vintage in that link, so it shows the wine as a whole.</p> : null}
        <Vintages wineId={page.wineId} vintages={page.vintages} chosen={chosen} pageOrigin={page.origin} />
        <Facts facts={page.facts} pageOrigin={page.origin} />
        {/* Another session has nothing of the one before it, so its parts go instead of being hidden. */}
        <HeldScreen held={held} onRetry={readAgain}>
          {shown.session !== changes ? null : (
            <div className="grid gap-lg">
              {accountId === null
                ? (
                  <div className="grid justify-items-start gap-sm">
                    <p>Do you have this wine? Sign in to link yours to this page.</p>
                    <a href={signInTo(wineAddress({ wineId: page.wineId, editionId: chosen?.editionId ?? null }))} className={PRIMARY_LINK}>Sign in</a>
                  </div>
                )
                : <OwnWines key={`${page.wineId} ${accountId}`} wineId={page.wineId} accountId={accountId} check={checks} />}
              <WinePanels wineId={page.wineId} editionId={chosen?.editionId ?? null} accountId={accountId} />
              <ReportButton item={{ kind: "wine_page", id: page.wineId }} accountId={accountId} />
            </div>
          )}
        </HeldScreen>
      </div>
    </>
  );
}

function Head({ name, producer, children }: { name: string; producer?: string; children?: ReactNode }) {
  return (
    <header className={styles.pageHead}>
      {producer ? <p className="mb-xs font-medium text-ink wrap-anywhere">{producer}</p> : null}
      <h1 className="font-serif wrap-anywhere">{name}</h1>
      {children}
    </header>
  );
}
