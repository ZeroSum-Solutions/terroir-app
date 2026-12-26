import type { Metadata } from "next";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";
import styles from "../service/pilot-flow.module.css";
import { Directory } from "./directory";
import { ProducerPage } from "./producer-page";

export const metadata: Metadata = { title: "Producers" };

type Asked = { id?: string | string[] };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function ProducersPage({ searchParams }: { searchParams: Promise<Asked> }) {
  const asked = await searchParams;
  const id = one(asked.id);
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        {id !== undefined ? <ProducerPage key={id} id={producerPageIdSchema.safeParse(id).success ? id : null} /> : (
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
