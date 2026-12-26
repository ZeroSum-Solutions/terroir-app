import type { Metadata } from "next";
import { Suspense } from "react";

import styles from "../../service/pilot-flow.module.css";
import { UnitDetail } from "./unit-detail";

export const metadata: Metadata = { title: "Storage unit" };

export default function StorageUnitPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading…</p>}><UnitDetail /></Suspense>
      </div>
    </main>
  );
}
