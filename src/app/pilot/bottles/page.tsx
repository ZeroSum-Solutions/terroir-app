import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { BottleHistory } from "./bottle-history";

export const metadata: Metadata = { title: "Bottle history" };

export default async function BottlesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id, tenantId } = await searchParams;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}><BottleHistory bottleId={typeof id === "string" ? id : null} tenantId={typeof tenantId === "string" ? tenantId : null} /></div>
    </main>
  );
}
