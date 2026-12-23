import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { BrokenVenueLink } from "../broken-venue-link";
import { isBrokenVenueLink, venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { TodayClient } from "./today-client";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage({ searchParams }: { searchParams: Promise<VenueParams> }) {
  const initialScope = venueScopeFromParams(await searchParams);
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Today</h1>
          <p>What needs a decision at this venue, and what happened recently. Nothing here changes stock until someone confirms it.</p>
        </header>
        {isBrokenVenueLink(initialScope) ? <BrokenVenueLink /> : <TodayClient initialScope={initialScope} />}
      </div>
    </main>
  );
}
