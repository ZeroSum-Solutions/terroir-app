import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { NotReadyPage } from "../shell/not-ready-page";
import { ListBottle } from "./list-bottle";

export const metadata: Metadata = { title: "Market" };

/** `bottle` lists one of the reader's own bottles. */
export default async function MarketPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { bottle } = await searchParams;
  if (typeof bottle !== "string") return <NotReadyPage title="Market" />;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <header className={styles.pageHead}><h1 className="font-serif">List a bottle</h1></header>
        <ListBottle bottleId={bottle} />
      </div>
    </main>
  );
}
