import type { Metadata } from "next";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";
import styles from "../service/pilot-flow.module.css";
import { AddProducer } from "./add-producer";
import { Directory } from "./directory";
import { ProducerPage } from "./producer-page";

export const metadata: Metadata = { title: "Producers" };

type Asked = { id?: string | string[]; add?: string | string[] };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function ProducersPage({ searchParams }: { searchParams: Promise<Asked> }) {
  const asked = await searchParams;
  const [id, add] = [one(asked.id), one(asked.add)];
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        {id !== undefined ? <ProducerPage key={id} id={producerPageIdSchema.safeParse(id).success ? id : null} /> : add !== undefined ? (
          <>
            <header className={styles.pageHead}>
              <h1 className="font-serif">Add a producer</h1>
              <p>Only a name and a country. Whoever works there can claim the page and tell the rest.</p>
            </header>
            <AddProducer start={add} />
          </>
        ) : (
          <>
            <header className={styles.pageHead}>
              <h1 className="font-serif">Producers</h1>
              <p>The people and houses who make the wine. Look one up, or browse them all.</p>
            </header>
            <Directory />
          </>
        )}
      </div>
    </main>
  );
}
