import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { TodayClient } from "./today-client";

export const metadata: Metadata = { title: "Today" };

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ businessId?: string | string[]; venueId?: string | string[] }> }) {
  const params = await searchParams;
  const initialScope = typeof params.businessId === "string" && typeof params.venueId === "string"
    ? { businessId: params.businessId, venueId: params.venueId } : undefined;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Today</h1>
          <p>What needs a decision at this venue, and what happened recently. Nothing here changes stock until someone confirms it.</p>
        </header>
        <TodayClient initialScope={initialScope} />
      </div>
    </main>
  );
}
