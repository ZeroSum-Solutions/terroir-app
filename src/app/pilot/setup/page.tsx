import type { Metadata } from "next";
import styles from "../service/pilot-flow.module.css";
import { Suspense } from "react";
import { SetupClient } from "./setup-client";

export const metadata: Metadata = { title: "Set up your restaurant" };

export default function SetupPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Set up your restaurant</h1>
          <p>Three short steps. You can leave and come back; what you saved stays saved.</p>
        </header>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading your setup…</p>}>
          <SetupClient />
        </Suspense>
      </div>
    </main>
  );
}
