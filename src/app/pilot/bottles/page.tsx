import type { Metadata } from "next";

import styles from "../service/pilot-flow.module.css";
import { BottleHistory } from "./bottle-history";
import { BottleRecords } from "./bottle-records";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Two pages with one address. A screen reader names the new page only when its title is another one. */
export const generateMetadata = async ({ searchParams }: Props): Promise<Metadata> => ({ title: (await searchParams).id === undefined ? "Your bottle histories" : "Bottle history" });

export default async function BottlesPage({ searchParams }: Props) {
  const { id } = await searchParams;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>{id === undefined ? <BottleRecords /> : <BottleHistory bottleId={typeof id === "string" ? id : null} />}</div>
    </main>
  );
}
