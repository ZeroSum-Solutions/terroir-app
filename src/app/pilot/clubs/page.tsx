import { Suspense } from "react";
import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { ClubsHome } from "./clubs-home";

export const metadata: Metadata = { title: "Clubs" };

export default function ClubsPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 tabIndex={-1} className="font-serif focus-ring">Clubs</h1>
          <p>Meet people who taste together, near you or anywhere.</p>
        </header>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading…</p>}><ClubsHome /></Suspense>
      </div>
    </main>
  );
}
