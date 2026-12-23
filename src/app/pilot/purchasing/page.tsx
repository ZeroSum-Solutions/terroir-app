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
          <p>Nothing here places an order.</p>
        </header>
        <PurchasingClient initialScope={initialScope} />
      </div>
    </main>
  );
}
