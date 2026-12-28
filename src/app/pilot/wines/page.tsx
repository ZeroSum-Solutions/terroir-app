import type { Metadata } from "next";

import { editionIdSchema, wineIdSchema } from "@/domains/pilot/wines/port";
import styles from "../service/pilot-flow.module.css";
import { NotReadyPage } from "../shell/not-ready-page";
import { WineClient } from "./wine-client";

export const metadata: Metadata = { title: "Wines" };

/** With `?id=` one wine's page, and with `&edition=` one of its vintages. Finding and browsing are not built yet. */
export default async function WinesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id, edition } = await searchParams;
  if (id === undefined) return <NotReadyPage title="Wines" />;
  const wineId = wineIdSchema.safeParse(id).data ?? null, editionId = editionIdSchema.safeParse(edition).data ?? null;
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>
        <WineClient key={wineId} id={wineId} edition={editionId} brokenEdition={edition !== undefined && editionId === null} />
      </div>
    </main>
  );
}
