import type { Metadata } from "next";
import styles from "../service/pilot-flow.module.css";
import { Suspense } from "react";
import { TeamClient } from "./team-client";

export const metadata: Metadata = { title: "Team access" };

export default function TeamPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Team access</h1>
          <p>Choose who can open your restaurant and what each person can do.</p>
        </header>
        <Suspense fallback={<p role="status" className="text-control text-ink-soft">Loading your team…</p>}>
          <TeamClient />
        </Suspense>
      </div>
    </main>
  );
}
