import styles from "../service/pilot-flow.module.css";
import { AccountClient } from "./account-client";

/** The whole /pilot/account screen; its page file only names the title and renders this. */
export function AccountScreen() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}>
          <h1 className="font-serif">Your account</h1>
          <p>See who is signed in, change your password or sign out.</p>
        </header>
        <AccountClient />
      </div>
    </main>
  );
}
