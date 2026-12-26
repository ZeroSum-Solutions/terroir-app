import type { Metadata } from "next";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";
import styles from "../service/pilot-flow.module.css";
import { NotReadyPage } from "../shell/not-ready-page";
import { ProducerPage } from "./producer-page";

export const metadata: Metadata = { title: "Producers" };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function ProducersPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const id = one((await searchParams).id);
  if (id === undefined) return <NotReadyPage title="Producers" />;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <ProducerPage key={id} id={producerPageIdSchema.safeParse(id).success ? id : null} />
      </div>
    </main>
  );
}
