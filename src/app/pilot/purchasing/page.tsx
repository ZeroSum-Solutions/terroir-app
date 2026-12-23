import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { PurchasingClient } from "./purchasing-client";

export const metadata: Metadata = { title: "Purchasing" };

type Params = { businessId?: string | string[]; venueId?: string | string[] };

/** No ids at all means no venue was chosen. A missing, empty or repeated one is a broken link, which the server refuses. */
export default async function PurchasingPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { businessId, venueId } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  const initialScope = businessId === undefined && venueId === undefined
    ? undefined : { businessId: one(businessId), venueId: one(venueId) };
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
