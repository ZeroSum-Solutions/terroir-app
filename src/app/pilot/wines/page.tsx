import type { Metadata } from "next";

import { catalogEntrySchema, editionIdSchema, vintageSchema, wineIdSchema } from "@/domains/pilot/wines/port";
import styles from "../service/pilot-flow.module.css";
import { AddWine } from "./add-wine";
import { EntryClient } from "./entry-client";
import { askedOf } from "./find-address";
import { FindClient } from "./find-client";
import { ReviewMerges } from "./review-merges";
import { ReviewPages } from "./review-pages";
import { WineClient } from "./wine-client";

export const metadata: Metadata = { title: "Wines" };
type Params = Record<string, string | string[] | undefined>;

/** Finding and browsing. With `?id=` one wine's page, with `&edition=` one of its vintages, with `?entry=` a wine that only a catalog lists, with `?add=` the form that adds a wine, and with `?review=` what moderators look at: `merges` or `pages`. A wine's page with `&check=` has what they check. */
export default async function WinesPage({ searchParams }: { searchParams: Promise<Params> }) {
  return (
    <main className={styles.flow}>
      <div className={`${styles.content} ${styles.prose}`}>{partFor(await searchParams)}</div>
    </main>
  );
}

function partFor(params: Params) {
  const { id, edition, entry, catalog = "xwines", vintage, add, review, check } = params;
  if (id !== undefined) {
    const wineId = wineIdSchema.safeParse(id).data ?? null, editionId = editionIdSchema.safeParse(edition).data ?? null;
    return <WineClient key={wineId} id={wineId} edition={editionId} brokenEdition={edition !== undefined && editionId === null} check={check === undefined ? null : check === "merged" ? "merged" : "yes"} />;
  }
  if (entry !== undefined) {
    const of = catalogEntrySchema.safeParse({ catalog, entryId: entry }).data ?? null;
    return <EntryClient key={of && `${of.catalog}-${of.entryId}`} of={of} vintage={vintageSchema.safeParse(vintage === "non_vintage" ? vintage : Number(vintage)).data ?? null} />;
  }
  if (add !== undefined) return <AddWine />;
  if (review !== undefined) return review === "pages" ? <ReviewPages /> : <ReviewMerges />;
  return <FindClient asked={askedOf(params)} />;
}
