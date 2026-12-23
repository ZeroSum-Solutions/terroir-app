import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { agentId } from "@/domains/agents";
import { BrokenVenueLink } from "../broken-venue-link";
import { isBrokenVenueLink, venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { TodayClient } from "./today-client";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage({ searchParams }: { searchParams: Promise<VenueParams & { proposalId?: string | string[] }> }) {
  const params = await searchParams;
  const initialScope = venueScopeFromParams(params);
  // A link from a chat names one receipt or count, which can be older than the lists reach.
  const opened = agentId.safeParse(params.proposalId);
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Today</h1>
          <p>What needs a decision at this venue, and what happened recently. Nothing here changes stock until someone confirms it.</p>
        </header>
        {isBrokenVenueLink(initialScope) ? <BrokenVenueLink /> : <TodayClient initialScope={initialScope} openedId={opened.success ? opened.data : undefined} />}
      </div>
    </main>
  );
}
