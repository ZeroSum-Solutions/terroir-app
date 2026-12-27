import { Suspense } from "react";
import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { Desk } from "./desk";

export const metadata: Metadata = { title: "Moderation desk" };

export default function SafetyDeskPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Moderation desk</h1>
        </header>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading…</p>}><Desk /></Suspense>
      </div>
    </main>
  );
}
