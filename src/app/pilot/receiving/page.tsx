import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { BrokenVenueLink } from "../broken-venue-link";

import { isBrokenVenueLink, venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { ReceivingClient } from "./receiving-client";

export const metadata: Metadata = { title: "Receive stock" };

export default async function ReceivingPage({ searchParams }: {
  searchParams: Promise<VenueParams>;
}) {
  const initialScope = venueScopeFromParams(await searchParams);
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Receive stock</h1>
          <p>Find the wine that arrived, enter how many, and save it to stock.</p>
        </header>
        {isBrokenVenueLink(initialScope) ? <BrokenVenueLink /> : <ReceivingClient
          key={initialScope ? `${initialScope.businessId}:${initialScope.venueId}` : "unselected"}
          initialScope={initialScope}
        />}
      </div>
    </main>
  );
}
