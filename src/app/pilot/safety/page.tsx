import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { MySafety } from "./my-safety";

export const metadata: Metadata = { title: "Safety" };

export default function SafetyPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Safety</h1>
          <p>Who you blocked or muted, what you reported, and what moderators decided about you.</p>
        </header>
        <MySafety />
      </div>
    </main>
  );
}
