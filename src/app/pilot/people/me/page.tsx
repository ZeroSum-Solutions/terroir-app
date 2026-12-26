import type { Metadata } from "next";

import styles from "../../service/pilot-flow.module.css";
import { MeClient } from "./me-client";

export const metadata: Metadata = { title: "Your profile" };

export default function MyProfilePage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Your profile</h1>
          <p>Your name on Terroir, and who can see your profile.</p>
        </header>
        <MeClient />
      </div>
    </main>
  );
}
