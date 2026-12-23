import type { Metadata } from "next";
import styles from "../../service/pilot-flow.module.css";
import { Suspense } from "react";
import { VenueSettingsClient } from "../venue-settings/venue-settings-client";

export const metadata: Metadata = { title: "Venue settings" };

export default function VenueSettingsPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Venue settings</h1>
          <p>The time zone, start of day and currency Terroir uses for this venue.</p>
        </header>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading your venue…</p>}>
          <VenueSettingsClient />
        </Suspense>
      </div>
    </main>
  );
}
