import styles from "../service/pilot-flow.module.css";
import type { Metadata } from "next";
import { venueScopeFromParams, type VenueParams } from "@/lib/pilot/venue-params";
import { ListClient } from "./list-client";

export const metadata: Metadata = { title: "Wine list" };

export default async function ListPage({ searchParams }: { searchParams: Promise<VenueParams> }) {
  const initialScope = venueScopeFromParams(await searchParams);
  return (
    <main className={styles.flow}>
      <div className={styles.content}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Wine list</h1>
          <p>The wines this venue sells, and their prices. Nothing here changes stock.</p>
        </header>
        <ListClient initialScope={initialScope} />
      </div>
    </main>
  );
}
