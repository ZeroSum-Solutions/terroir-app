"use client";

import Link from "next/link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { useEffect, useRef, useState } from "react";
import { setupStatusViewSchema, teamListSchema, type SetupStatusView, type TeamList } from "@/domains/setup/onboarding-contract";
import { CARD, INPUT, NOTHING_UNFINISHED, PRIMARY_LINK, sendSetup, UnfinishedContext, useSessionRevision, type Refused } from "../setup/setup-api";
import { confirmedAt, failedAt, heldBy, HeldScreen, mayPass, type Confirmed } from "../setup/held-screen";
import { LinkNotice } from "../setup/link-notice";
import { ownedBusiness, ownedTeam, useOwnedLink } from "../setup/owned-link";
import { TeamPanel } from "./team-panel";

type Owned = SetupStatusView["owned"];
type Load =
  | { kind: "loading" } | { kind: "signed-out" } | { kind: "no-restaurant"; works: boolean } | { kind: "disabled" }
  | { kind: "unavailable"; message: string }
  /** `businessId` is empty when the link names a restaurant that isn't theirs, or a venue that isn't that restaurant's. */
  | { kind: "ready"; account: string; owned: Owned; businessId: string; businessName: string; team: TeamList | null; confirmed: Confirmed; session: number; version: number; asked: number };

/**
 * Reads who has access to the owner's restaurant. Everything typed or in flight lives in the panel, which starts over
 * for another account or restaurant and leaves the page whenever the list can't be shown.
 */
export function TeamClient() {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [again, setAgain] = useState(0);
  const [cleared, setCleared] = useState(0);
  const [unfinished, setUnfinished] = useState(NOTHING_UNFINISHED);
  const link = useOwnedLink(`${session.changes}:${load.kind === "ready" ? load.account : ""}`, (ids) => load.kind === "ready" && !!ownedTeam(load.owned, ids), unfinished.held);
  const { businessId, venueId } = link;
  const readFor = useRef<string | null>(null);

  useEffect(() => {
    // Coming back to the tab only reads again. Until that says whose list this is, the list is held out of sight.
    // Another venue of the same restaurant has the same team, however the address names it, so its typing is kept too.
    const failed = (sent: Refused) => setLoad((shown) => mayPass(sent) && shown.kind === "ready" && shown.team && shown.session === session.changes && shown.asked === reload && ownedTeam(shown.owned, { businessId, venueId })?.businessId === shown.businessId
      ? { ...shown, confirmed: failedAt(session.checks, sent.message) }
      : sent.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: sent.message });
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusViewSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!status.ok) { failed(status); return; }
      if (status.data.actor === "disabled") { setLoad({ kind: "disabled" }); return; }
      const owned = status.data.owned;
      if (owned.length === 0) { setLoad({ kind: "no-restaurant", works: status.data.otherAccess }); return; }
      const { accountId } = status.data;
      const another = readFor.current !== null && readFor.current !== accountId;
      readFor.current = accountId;
      // What was kept on screen for the last account goes first, so this one's read starts from the address itself.
      if (another) { setLoad({ kind: "loading" }); setReload((value) => value + 1); return; }
      const business = ownedTeam(owned, { businessId, venueId });
      if (!business) {
        // The header may name that other restaurant, so no team is shown in its place until someone chooses.
        setLoad({ kind: "ready", account: accountId, owned, businessId: "", businessName: "", team: null, confirmed: confirmedAt(session.checks), session: session.changes, version: 0, asked: reload });
        return;
      }
      const { businessName } = business;
      // Before the next read: the list of another restaurant goes now.
      setLoad((shown) => shown.kind !== "ready" || shown.businessId === business.businessId ? shown
        : { ...shown, owned, businessId: business.businessId, businessName, team: null, confirmed: confirmedAt(session.checks) });
      const team = await sendSetup(`/api/pilot/team?businessId=${encodeURIComponent(business.businessId)}`, teamListSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!team.ok) { failed(team); return; }
      setLoad((previous) => ({
        kind: "ready", account: accountId, owned, businessId: business.businessId, businessName, team: team.data, confirmed: confirmedAt(session.checks),
        session: session.changes, version: previous.kind === "ready" ? previous.version + 1 : 0, asked: reload,
      }));
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, reload, businessId, venueId, again]);

  if (load.kind === "loading" || (load.kind === "ready" && load.session !== session.changes)) return <p role="status" className="text-control text-ink-soft">Loading your team…</p>;
  if (load.kind === "signed-out") return <p className="text-control">Sign in to manage your team. <Link href="/login" className="underline focus-ring">Sign in</Link></p>;
  if (load.kind === "unavailable") return (
    <div className="grid justify-items-start gap-md">
      <p role="alert" className="text-control text-risk-ink">{load.message}</p>
      <PressButton onClick={() => { setLoad({ kind: "loading" }); setReload((value) => value + 1); }}>Try again</PressButton>
    </div>
  );
  if (load.kind === "disabled") return <p role="alert" className={CARD}>This account is turned off. Ask the restaurant&apos;s owner to check it.</p>;
  if (load.kind === "no-restaurant") {
    return load.works ? (
      <section className={CARD}>
        <p className="text-control">Only the restaurant’s owner can change who has access. Ask them if something here should be different for you.</p>
        <Link href="/pilot" className={`mt-md ${PRIMARY_LINK}`}>Back to your venue</Link>
      </section>
    ) : (
      <section className={CARD}>
        <p className="text-control">You can give people access once your restaurant is set up.</p>
        <Link href="/pilot/setup" className={`mt-md ${PRIMARY_LINK}`}>Set up your restaurant</Link>
      </section>
    );
  }
  // Unlike a change, this keeps what was typed if it fails too.
  const checkAgain = () => {
    setLoad((shown) => shown.kind === "ready" ? { ...shown, confirmed: { ...shown.confirmed, failed: null } } : shown);
    setAgain((value) => value + 1);
  };
  const wanted = ownedTeam(load.owned, link)?.businessId ?? "";
  return (
    <UnfinishedContext value={setUnfinished}><HeldScreen held={heldBy(load.confirmed, session.checks)} onRetry={checkAgain} onClear={unfinished.typed > 0 ? () => setCleared((value) => value + 1) : undefined}>
      <LinkNotice link={link} held={unfinished.held} />
      <div className="grid gap-xl">
        {load.owned.length > 1 || wanted === "" ? (
          <label className="block text-control">Restaurant
            <SelectField className={INPUT} value={wanted} onChange={(event) => link.choose(event.target.value, ownedBusiness(load.owned, event.target.value)?.venues[0]?.venueId)}>
              {wanted === "" ? <option value="" disabled>Choose a restaurant</option> : null}
              {load.owned.map((item) => <option key={item.businessId} value={item.businessId}>{item.businessName}</option>)}
            </SelectField>
          </label>
        ) : null}
        {/* From the moment another restaurant is chosen, nothing here may still change the earlier one. */}
        {load.team && load.businessId === wanted ? (
          <TeamPanel key={`${load.account}:${load.businessId}`} businessName={load.businessName} team={load.team} linkedVenue={link.venueId} version={load.version} cleared={cleared} maySend={link.maySend}
            onChanged={() => setReload((value) => value + 1)} />
        ) : wanted === "" ? <p role="alert" className={CARD}>This link doesn’t name a restaurant and venue you own. Choose whose team to manage.</p>
          : <p role="status" className="text-control text-ink-soft">Loading your team…</p>}
      </div>
    </HeldScreen></UnfinishedContext>
  );
}
