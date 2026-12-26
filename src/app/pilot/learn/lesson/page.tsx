import type { Metadata } from "next";

import { learnQuerySchema } from "@/domains/pilot/learn/port";

import styles from "../../service/pilot-flow.module.css";
import { LessonReader } from "./lesson-reader";

export const metadata: Metadata = { title: "Lesson" };

/** `/pilot/learn/lesson?id=`. An address without a lesson's id is answered like a lesson that is gone. */
export default async function LessonPage({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  const asked = learnQuerySchema.safeParse({ view: "lesson", id: typeof id === "string" ? id.toLowerCase() : null });
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <LessonReader id={asked.success && asked.data.view === "lesson" ? asked.data.id : null} />
      </div>
    </main>
  );
}
