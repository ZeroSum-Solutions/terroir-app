import { Suspense } from "react";
import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { EventScreen } from "./event-screen";

export const metadata: Metadata = { title: "Tasting" };

export default function EventPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading…</p>}><EventScreen /></Suspense>
      </div>
    </main>
  );
}
