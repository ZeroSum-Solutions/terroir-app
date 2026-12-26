import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { YourProducers } from "../your-producers";

export const metadata: Metadata = { title: "Your producers" };

export default function ManageProducersPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Your producers</h1>
          <p>The pages you help to run, and who asked you to.</p>
        </header>
        <YourProducers />
      </div>
    </main>
  );
}
