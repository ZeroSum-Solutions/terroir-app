import { Suspense } from "react";
import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { ClubScreen } from "./club-screen";

export const metadata: Metadata = { title: "Club" };

export default function ClubPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading…</p>}><ClubScreen /></Suspense>
      </div>
    </main>
  );
}
