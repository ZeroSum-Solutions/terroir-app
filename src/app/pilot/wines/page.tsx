import type { Metadata } from "next";

import { editionIdSchema, findTextSchema, wineIdSchema } from "@/domains/pilot/wines/port";
import styles from "../service/pilot-flow.module.css";
import { AddWine } from "./add-wine";
import { askedOf } from "./find-address";
import { FindClient } from "./find-client";
import { WineClient } from "./wine-client";

export const metadata: Metadata = { title: "Wines" };
type Params = Record<string, string | string[] | undefined>;

/** Finding and browsing. With `?id=` one wine's page, with `&edition=` one of its vintages, and with `?add=` the form that adds a wine. */
export default async function WinesPage({ searchParams }: { searchParams: Promise<Params> }) {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>{partFor(await searchParams)}</div>
    </main>
  );
}

function partFor(params: Params) {
  const { id, edition, add, words } = params;
  if (id !== undefined) {
    const wineId = wineIdSchema.safeParse(id).data ?? null, editionId = editionIdSchema.safeParse(edition).data ?? null;
    return <WineClient key={wineId} id={wineId} edition={editionId} brokenEdition={edition !== undefined && editionId === null} />;
  }
  if (add !== undefined) return <AddWine words={findTextSchema.safeParse(words).data ?? null} />;
  return <FindClient asked={askedOf(params)} />;
}
