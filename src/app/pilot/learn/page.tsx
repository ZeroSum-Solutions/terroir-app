import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { LessonList } from "./lesson-list";

export const metadata: Metadata = { title: "Learn" };

export default function LearnPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Learn</h1>
          <p>Short lessons about wine. Each one says who wrote it and where its facts come from.</p>
        </header>
        <LessonList />
      </div>
    </main>
  );
}
