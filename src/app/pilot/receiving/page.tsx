import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";

import { ReceivingClient } from "./receiving-client";

export const metadata: Metadata = { title: "Receive stock" };

export default async function ReceivingPage({ searchParams }: {
  searchParams: Promise<{ businessId?: string | string[]; venueId?: string | string[] }>;
}) {
  const params = await searchParams;
  const initialScope = typeof params.businessId === "string" && typeof params.venueId === "string"
    ? { businessId: params.businessId, venueId: params.venueId }
    : undefined;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Receive stock</h1>
          <p>Review what arrived, then record the approved format and quantity.</p>
        </header>
        <ReceivingClient
          key={initialScope ? `${initialScope.businessId}:${initialScope.venueId}` : "unselected"}
          initialScope={initialScope}
        />
      </div>
    </main>
  );
}
