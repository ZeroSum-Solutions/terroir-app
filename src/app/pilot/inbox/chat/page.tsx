import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import styles from "../../service/pilot-flow.module.css";
import { ChatScreen } from "./open-chat";

export const metadata: Metadata = { title: "Chat" };

export default function ChatPage() {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <Link href="/pilot/inbox" className="mb-sm inline-flex min-h-11 items-center focus-ring">Back to your inbox</Link>
        <header className={styles.pageHead}><h1 className="font-serif">Chat</h1></header>
        <Suspense><ChatScreen /></Suspense>
      </div>
    </main>
  );
}
