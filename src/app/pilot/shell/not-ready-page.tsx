import styles from "../service/pilot-flow.module.css";

/** What a consumer page says until its lane builds it. The same words as `src/lib/pilot/not-ready.ts`. */
export function NotReadyPage({ title }: { title: string }) {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">{title}</h1>
          <p>This part of Terroir is not ready yet.</p>
        </header>
      </div>
    </main>
  );
}
