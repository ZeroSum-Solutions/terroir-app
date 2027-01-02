import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { BottleHistory } from "./bottle-history";
import { GoneBottles } from "./gone-bottles";

type Asked = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Asked): Promise<Metadata> {
  return { title: (await searchParams).id === undefined ? "Bottles that left" : "Bottle history" };
}

/** One bottle's history, or without an id the bottles that left: the others are on the collection page. */
export default async function BottlesPage({ searchParams }: Asked) {
  const { id, tenantId } = await searchParams, from = typeof tenantId === "string" ? tenantId : null;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        {id === undefined ? <GoneBottles tenantId={from} /> : <BottleHistory bottleId={typeof id === "string" ? id : null} tenantId={from} />}
      </div>
    </main>
  );
}
