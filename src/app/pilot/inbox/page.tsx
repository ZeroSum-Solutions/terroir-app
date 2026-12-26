import type { Metadata } from "next";
import { Suspense } from "react";

import styles from "../service/pilot-flow.module.css";
import { MyInbox } from "./my-inbox";

export const metadata: Metadata = { title: "Inbox" };

export default function InboxPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">Inbox</h1></header>
        <Suspense><MyInbox /></Suspense>
      </div>
    </main>
  );
}
