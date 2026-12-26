import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { Scan } from "./scan";

export const metadata: Metadata = { title: "Scan a label" };

export default function LabelPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose} pb-[env(safe-area-inset-bottom)]`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Scan a label</h1>
          <p>Find a wine by the words on its label. You choose which one it is.</p>
        </header>
        <Scan />
      </div>
    </main>
  );
}
