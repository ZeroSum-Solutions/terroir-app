import type { Metadata } from "next";
import { Suspense } from "react";

import styles from "../service/pilot-flow.module.css";
import { StorageList } from "./storage-list";

export const metadata: Metadata = { title: "Storage" };

export default function StoragePage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Storage</h1>
          <p>Your racks, fridges and bins, and which bottle is in which slot.</p>
        </header>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading your storage…</p>}><StorageList /></Suspense>
      </div>
    </main>
  );
}
