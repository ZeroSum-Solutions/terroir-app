import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { JoinClient } from "./join-client";

export const metadata: Metadata = { title: "Join Terroir" };

export default function JoinPage() {
  return (
    <main className={styles.flow}>
      {/* A visitor has no tab bar, so nothing else keeps the last button clear of the phone's own bar. */}
      <div className={`${styles.content} ${styles.prose} pb-[env(safe-area-inset-bottom)]`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Join Terroir</h1>
        </header>
        <JoinClient />
      </div>
    </main>
  );
}
