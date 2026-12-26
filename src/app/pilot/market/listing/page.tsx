import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { MarketTabs } from "../market-tabs";
import { OneListing } from "../one-listing";

export const metadata: Metadata = { title: "Listing" };

export default async function ListingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">Listing</h1></header>
        <MarketTabs current={null} />
        <OneListing listingId={typeof id === "string" ? id : null} />
      </div>
    </main>
  );
}
