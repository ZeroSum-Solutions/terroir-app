import type { Metadata } from "next";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";
import styles from "../../service/pilot-flow.module.css";
import { TeamPage } from "../team-page";
import { YourProducers } from "../your-producers";

export const metadata: Metadata = { title: "Your producers" };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const pageId = (value: string) => (producerPageIdSchema.safeParse(value).success ? value : null);

export default async function ManageProducersPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const id = one((await searchParams).id);
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        {id !== undefined ? (
          <>
            <header className={styles.pageHead}>
              <h1 className="font-serif">Producer team</h1>
              <p>Who looks after a producer’s page, and what they did for it.</p>
            </header>
            <TeamPage key={id} id={pageId(id)} />
          </>
        ) : (
          <>
            <header className={styles.pageHead}>
              <h1 className="font-serif">Your producers</h1>
              <p>The pages you help to run, and who asked you to.</p>
            </header>
            <YourProducers />
          </>
        )}
      </div>
    </main>
  );
}
