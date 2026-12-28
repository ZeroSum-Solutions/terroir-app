import type { Metadata } from "next";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";
import styles from "../../service/pilot-flow.module.css";
import { ClaimsDesk } from "../claims-desk";
import { PageForm } from "../page-form";
import { TeamPage } from "../team-page";
import { YourProducers } from "../your-producers";

export const metadata: Metadata = { title: "Your producers" };

type Asked = Partial<Record<"id" | "edit" | "claims" | "of", string | string[]>>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const pageId = (value: string) => (producerPageIdSchema.safeParse(value).success ? value : null);

export default async function ManageProducersPage({ searchParams }: { searchParams: Promise<Asked> }) {
  const asked = await searchParams;
  const [id, edit, claims] = [one(asked.id), pageId(one(asked.edit) ?? ""), one(asked.claims)];
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        {claims !== undefined ? (
          <>
            <header className={styles.pageHead}>
              <h1 className="font-serif">Producer claims</h1>
              <p>For moderators. Who says they work for a producer, and what was decided.</p>
            </header>
            <ClaimsDesk state={claims === "accepted" || claims === "past" ? claims : "waiting"} of={pageId(one(asked.of) ?? "")} />
          </>
        ) : id !== undefined ? (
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
              <h1 className="font-serif">{edit ? "Change the page" : "Your producers"}</h1>
              <p>{edit ? "Everybody can read what you write here, also a name in it. Only your team sees who wrote it." : "The pages you help to run, and who asked you to."}</p>
            </header>
            {edit ? <PageForm key={edit} id={edit} /> : <YourProducers />}
          </>
        )}
      </div>
    </main>
  );
}
