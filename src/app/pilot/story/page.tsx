import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { WatchedWines } from "./watched-wines";

export const metadata: Metadata = { title: "Wine stories" };

export default function StoryPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Wines you watch</h1>
          <p>What is new about each since you last read its story. Nobody else can see this list.</p>
        </header>
        <WatchedWines />
      </div>
    </main>
  );
}
