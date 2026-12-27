import type { Metadata } from "next";

import { memberIdSchema } from "@/domains/pilot/people/port";
import styles from "../service/pilot-flow.module.css";
import { PeopleClient } from "./people-client";
import { PersonClient } from "./person-client";

export const metadata: Metadata = { title: "People" };

/** Finding people and the reader's own lists, or with `?id=` one person's page. */
export default async function PeoplePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        {id === undefined ? (
          <>
            <header className={styles.pageHead}><h1 className="font-serif">People</h1></header>
            <PeopleClient />
          </>
        ) : <PersonClient id={memberIdSchema.safeParse(id).data ?? null} />}
      </div>
    </main>
  );
}
