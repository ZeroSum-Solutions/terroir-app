"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import type { ProposalView } from "@/domains/agents";
import { PressButton } from "@/components/terroir-ui/press-button";
import { ProposalCard } from "./proposal-card";
import { loadProposals, scopeQuery, type ProposalLoad, type VenueSelection } from "./today-api";

/** The person's review surface for agent proposals in one venue. */
export function TodayClient({ initialScope }: { initialScope?: VenueSelection }) {
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const reset=()=>setRevision(value=>value+1);
    window.addEventListener("terroir:session-changed",reset);
    return ()=>window.removeEventListener("terroir:session-changed",reset);
  },[]);
  return <ProposalList key={scopeQuery(initialScope)+":"+revision} initialScope={initialScope}/>;
}

function ProposalList({initialScope}:{initialScope?:VenueSelection}){
  const [load, setLoad] = useState<ProposalLoad | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    loadProposals(initialScope, controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      if(initialScope && result.kind==="loaded" && scopeQuery(result.scope)!==scopeQuery(initialScope)){
        setLoad({kind:"unavailable"});
        return;
      }
      setLoad(result);
    }, () => {if(!controller.signal.aborted)setLoad({kind:"unavailable"});});
    return () => controller.abort();
  }, [initialScope, attempt]);

  const replace = useCallback((next: ProposalView) => {
    setLoad((current) => current?.kind === "loaded"
      ? { ...current, proposals: current.proposals.map((item) => (item.id === next.id ? next : item)) } : current);
  }, []);

  if (load === null) return <p role="status">Loading proposals…</p>;
  if (load.kind === "signed-out") return <p>Sign in required. <Link href="/pilot">Sign in</Link></p>;
  if (load.kind === "denied") return <p>This venue is not assigned to you.</p>;
  if (load.kind === "unavailable") {
    return <div role="alert"><p>Proposals are temporarily unavailable.</p><PressButton onClick={() => setAttempt((n) => n + 1)}>Retry</PressButton></div>;
  }
  if (load.kind === "choices") {
    return (
      <nav aria-label="Choose a venue">
        <p>Choose the venue to review.</p>
        <ul className="flex flex-col gap-sm">
          {load.contexts.map((context) => (
            <li key={`${context.businessId}:${context.venueId}`}>
              <Link className="inline-flex min-h-11 items-center" href={`/pilot/today${scopeQuery(context)}`}>{context.businessName}: {context.venueName}</Link>
            </li>
          ))}
        </ul>
      </nav>
    );
  }
  const waiting = load.proposals.filter((item) => item.status === "pending").length;
  return (
    <section aria-label="Proposals" className="flex flex-col gap-md">
      <p role="status">{waiting === 0 ? "Nothing is waiting for you." : `${waiting} waiting for you.`}</p>
      {load.proposals.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} scope={load.scope} onChange={replace} />)}
    </section>
  );
}
