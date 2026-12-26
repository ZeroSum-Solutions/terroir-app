import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { PeopleClient } from "./people-client";

export const metadata: Metadata = { title: "People" };

export default function PeoplePage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">People</h1></header>
        <PeopleClient />
      </div>
    </main>
  );
}
