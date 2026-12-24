"use client";

import Link from "next/link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { useEffect, useState } from "react";
import { setupStatusViewSchema, teamListSchema, type SetupStatusView, type TeamList } from "@/domains/setup/onboarding-contract";
import { ChooseCard } from "../setup/choose-card";
import { CARD, INPUT, PRIMARY_LINK, sendSetup, useLinkedPlace, useSessionRevision, type Refused } from "../setup/setup-api";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "../setup/held-screen";
import { guarded } from "@/lib/pilot/guarded-link";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { TeamPanel } from "./team-panel";

type Owned = SetupStatusView["owned"];
type Load =
  | { kind: "loading" } | { kind: "signed-out" } | { kind: "no-restaurant"; works: boolean } | { kind: "disabled" }
  | { kind: "unavailable"; message: string }
  | { kind: "choose"; owned: Owned; session: number; check: number }
  | { kind: "ready"; account: string; owned: Owned; businessId: string; businessName: string; team: TeamList | null; confirmed: Confirmed; session: number; version: number; asked: string };

/**
 * Reads who has access to the owner's restaurant. Everything typed or in flight lives in the panel, which starts over
 * for another account or restaurant and leaves the page whenever the list can't be shown.
 */
export function TeamClient() {
  const { businessId, venueId } = useLinkedPlace();
  return <TeamAt key={`${businessId}:${venueId}`} link={{ businessId, venueId }} />;
}

function TeamAt({ link }: { link: ReturnType<typeof useLinkedPlace> }) {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [businessId, setBusinessId] = useState<string | null>(link.businessId);
  const [again, setAgain] = useState(0);
  const [cleared, setCleared] = useState(0);
  // Picking another restaurant would drop the panel, and with it the answer to a change on its way.
  const [changing, setChanging] = useState(false);
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  const asked = `${reload}:${businessId ?? ""}`;

  useEffect(() => {
    // Coming back to the tab only reads again. Until that says whose list this is, the list is held out of sight.
    const failed = (sent: Refused) => setLoad((shown) => mayPass(sent) && shown.kind === "ready" && shown.team && shown.session === session.changes && shown.asked === asked
      ? { ...shown, confirmed: failedAt(session.checks, sent.message) }
      : sent.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: sent.message });
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusViewSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!status.ok) { failed(status); return; }
      if (status.data.actor === "disabled") { setLoad({ kind: "disabled" }); return; }
      const owned = status.data.owned;
      const business = owned.find((item) => item.businessId === businessId) ?? (businessId !== null && businessId === link.businessId ? undefined : owned[0]);
      // The link names a restaurant this account doesn't own: read no team until one is picked.
      if (!business && owned.length > 0) { setLoad({ kind: "choose", owned, session: session.changes, check: session.checks }); return; }
      if (!business) { setLoad({ kind: "no-restaurant", works: status.data.otherAccess }); return; }
      const { accountId } = status.data, { businessName } = business;
      // Before the next read: another account's page goes now, and so does the list of another restaurant.
      setLoad((shown) => shown.kind !== "ready" ? shown : shown.account !== accountId ? { kind: "loading" }
        : shown.businessId === business.businessId ? shown
        : { ...shown, owned, businessId: business.businessId, businessName, team: null, confirmed: confirmedAt(session.checks) });
      const team = await sendSetup(`/api/pilot/team?businessId=${encodeURIComponent(business.businessId)}`, teamListSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!team.ok) { failed(team); return; }
      setLoad(() => ({
        kind: "ready", account: accountId, owned, businessId: business.businessId, businessName, team: team.data, confirmed: confirmedAt(session.checks),
        session: session.changes, version: reload, asked,
      }));
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, asked, reload, businessId, link.businessId, again]);

  if (load.kind === "loading" || ((load.kind === "ready" || load.kind === "choose") && load.session !== session.changes)
    // A return to the tab may be someone else's, so the names go until the check answers.
    || (load.kind === "choose" && load.check !== session.checks)) return <p role="status" className="text-control text-ink-soft">Loading your team…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to manage your team. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className="text-control text-risk-ink">{load.message}</p>
      <PressButton onClick={() => { setLoad({ kind: "loading" }); setReload((value) => value + 1); }}>Try again</PressButton>
    </div>
  );
  if (load.kind === "choose") return (
    <ChooseCard label="Restaurant" noun="restaurant">
      <SelectField className={INPUT} value="" onChange={(event) => { setLoad({ kind: "loading" }); setBusinessId(event.target.value); }}>
        <option value="" disabled>Choose a restaurant</option>
        {load.owned.map((item) => <option key={item.businessId} value={item.businessId}>{item.businessName}</option>)}
      </SelectField>
    </ChooseCard>
  );
  if (load.kind === "disabled") return <p role="alert" className={CARD}>This account is turned off. Ask the restaurant&apos;s owner to check it.</p>;
  if (load.kind === "no-restaurant") {
    return load.works ? (
      <section className={CARD}>
        <p className="text-control">Only the restaurant’s owner can change who has access. Ask them if something here should be different for you.</p>
        <Link href="/pilot" onClick={guarded("/pilot")} className={`mt-md ${PRIMARY_LINK}`}>Back to your venue</Link>
      </section>
    ) : (
      <section className={CARD}>
        <p className="text-control">You can give people access once your restaurant is set up.</p>
        <Link href="/pilot/setup" onClick={guarded("/pilot/setup")} className={`mt-md ${PRIMARY_LINK}`}>Set up your restaurant</Link>
      </section>
    );
  }
  // Unlike a change, this keeps what was typed if it fails too.
  const checkAgain = () => {
    setLoad((shown) => shown.kind === "ready" ? { ...shown, confirmed: { ...shown.confirmed, failed: null } } : shown);
    setAgain((value) => value + 1);
  };
  // From the moment another restaurant is picked, nothing can be given or taken away at the one left behind.
  const picked = load.owned.find((item) => item.businessId === businessId)?.businessId ?? load.businessId;
  return (
    <HeldScreen held={heldBy(load.confirmed, session.checks)} onRetry={checkAgain} onClear={() => setCleared((value) => value + 1)}>
      <div className="grid gap-xl">
        {load.owned.length > 1 ? (
          <label className="block text-control">Restaurant
            <SelectField className={INPUT} value={picked} disabled={changing} onChange={(event) => {
              // Picking another restaurant drops the panel and what was typed in it, so the screen is asked first.
              // The address stays as it is, so the question names this page and not another workspace.
              const next = event.target.value;
              if (requestWorkspaceNavigation(`${window.location.pathname}${window.location.search}`)) setBusinessId(next);
            }}>
              {load.owned.map((item) => <option key={item.businessId} value={item.businessId}>{item.businessName}</option>)}
            </SelectField>
          </label>
        ) : null}
        {load.team && picked === load.businessId ? (
          <TeamPanel key={`${load.account}:${load.businessId}`} businessName={load.businessName} team={load.team} version={load.version} cleared={cleared}
            venueId={load.businessId === link.businessId ? link.venueId : null} onBusy={setChanging} onChanged={() => setReload((value) => value + 1)} />
        ) : <p role="status" className="text-control text-ink-soft">Loading your team…</p>}
      </div>
    </HeldScreen>
  );
}
