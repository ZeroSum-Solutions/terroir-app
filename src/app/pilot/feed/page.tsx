import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { FeedClient } from "./feed-client";

export const metadata: Metadata = { title: "Feed" };

export default function FeedPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">Feed</h1></header>
        <FeedClient />
      </div>
    </main>
  );
}
