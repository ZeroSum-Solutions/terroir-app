"use client";

import Link from "next/link";
import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { useEffect, useState } from "react";
import { setupStatusViewSchema, teamListSchema, type SetupStatusView, type TeamList } from "@/domains/setup/onboarding-contract";
import { CARD, INPUT, PRIMARY_LINK, sendSetup, useSessionRevision, type Refused } from "../setup/setup-api";
import { TeamPanel } from "./team-panel";

type Owned = SetupStatusView["owned"];
type Load =
  | { kind: "loading" } | { kind: "signed-out" } | { kind: "no-restaurant"; works: boolean } | { kind: "disabled" }
  | { kind: "unavailable"; message: string }
  | { kind: "ready"; account: string; owned: Owned; businessName: string; team: TeamList; session: number; version: number; asked: string };

/**
 * Reads who has access to the owner's restaurant. Everything typed or in flight lives in the panel, which starts over
 * for another account or restaurant and leaves the page whenever the list can't be shown.
 */
export function TeamClient() {
  const session = useSessionRevision();
  const [reload, setReload] = useState(0);
  const [businessId, setBusinessId] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  const asked = `${reload}:${businessId ?? ""}`;

  useEffect(() => {
    // Coming back to the tab only reads again: when that takes too long, the page someone may be typing in stays.
    const failed = (sent: Refused) => setLoad((shown) => sent.code === "TIMEOUT" && shown.kind === "ready" && shown.session === session.changes && shown.asked === asked ? shown
      : sent.status === 401 ? { kind: "signed-out" } : { kind: "unavailable", message: sent.message });
    const controller = new AbortController();
    void (async () => {
      const status = await sendSetup("/api/pilot/setup", setupStatusViewSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!status.ok) { failed(status); return; }
      if (status.data.actor === "disabled") { setLoad({ kind: "disabled" }); return; }
      const owned = status.data.owned;
      const business = owned.find((item) => item.businessId === businessId) ?? owned[0];
      if (!business) { setLoad({ kind: "no-restaurant", works: status.data.otherAccess }); return; }
      const team = await sendSetup(`/api/pilot/team?businessId=${encodeURIComponent(business.businessId)}`, teamListSchema, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!team.ok) { failed(team); return; }
      setLoad((previous) => ({
        kind: "ready", account: status.data.accountId, owned, businessName: business.businessName, team: team.data,
        session: session.changes, version: previous.kind === "ready" ? previous.version + 1 : 0, asked,
      }));
    })();
    return () => controller.abort();
  }, [session.checks, session.changes, asked, businessId]);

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
  return (
    <div className="grid gap-xl">
      {load.owned.length > 1 ? (
        <label className="block text-control">Restaurant
          <SelectField className={INPUT} value={load.owned.some((item) => item.businessId === businessId) ? businessId! : load.team.businessId} onChange={(event) => setBusinessId(event.target.value)}>
            {load.owned.map((item) => <option key={item.businessId} value={item.businessId}>{item.businessName}</option>)}
          </SelectField>
        </label>
      ) : null}
      <TeamPanel key={`${load.account}:${load.team.businessId}`} businessName={load.businessName} team={load.team} version={load.version}
        onChanged={() => setReload((value) => value + 1)} />
    </div>
  );
}
