import type { Metadata } from "next";

import { producerPageIdSchema } from "@/domains/pilot/producers/port";
import styles from "../../service/pilot-flow.module.css";
import { PageForm } from "../page-form";
import { TeamPage } from "../team-page";
import { YourProducers } from "../your-producers";

export const metadata: Metadata = { title: "Your producers" };

type Asked = Partial<Record<"id" | "edit", string | string[]>>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const pageId = (value: string) => (producerPageIdSchema.safeParse(value).success ? value : null);

export default async function ManageProducersPage({ searchParams }: { searchParams: Promise<Asked> }) {
  const asked = await searchParams;
  const [id, edit] = [one(asked.id), pageId(one(asked.edit) ?? "")];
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
              <h1 className="font-serif">{edit ? "Change the page" : "Your producers"}</h1>
              <p>{edit ? "Readers never see who wrote it. Your team does, and moderators do if somebody reports it." : "The pages you help to run, and who asked you to."}</p>
            </header>
            {edit ? <PageForm key={edit} id={edit} /> : <YourProducers />}
          </>
        )}
      </div>
    </main>
  );
}
