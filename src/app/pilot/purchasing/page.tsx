import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { PurchasingClient } from "./purchasing-client";

export const metadata: Metadata = { title: "Purchasing" };

export default async function PurchasingPage({ searchParams }: { searchParams: Promise<VenueParams> }) {
  const initialScope = venueScopeFromParams(await searchParams);
  return (
    <main className={styles.flow}>
      <div className={styles.content}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Purchasing</h1>
          <p>What this venue is running low on, from its own stock and pours. Nothing here places an order or changes stock.</p>
        </header>
        <PurchasingClient initialScope={initialScope} />
      </div>
    </main>
  );
}
