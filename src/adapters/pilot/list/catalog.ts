import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { SetupUnavailable } from "@/adapters/pilot/setup/onboarding";
import { listedWineSchema, type ListedWine } from "@/domains/pilot/list/contract";
import type { VenueRef } from "./wine-list";

/** Wines on the list today, as row security shows them to the caller (the view keeps approvals in force only). */
const COLUMNS = "approval_id,business_id,venue_id,package_id,package_kind,volume_ml,vintage_kind,vintage_year,wine_name,producer_name";
const rowSchema = z.object({ approval_id: z.string(), business_id: z.string(), venue_id: z.string(), package_id: z.string(), package_kind: z.string(),
  volume_ml: z.number(), vintage_kind: z.string(), vintage_year: z.number().nullable(), wine_name: z.string(), producer_name: z.string() });
const BATCH = 100;

export type OnList = ListedWine & { approvalId: string };

/** The listed wines among the given approvals or packages. One that is missing is not on the list now. */
export async function readOnList(client: ReceivingDb, venue: VenueRef, by: "approval_id" | "package_id", ids: readonly string[]): Promise<OnList[]> {
  const wanted = [...new Set(ids)], found: OnList[] = [];
  for (let index = 0; index < wanted.length; index += BATCH) {
    const batch = wanted.slice(index, index + BATCH);
    const { data, error } = await client.from("pilot_v1_approved_catalog").select(COLUMNS)
      .eq("business_id", venue.businessId).eq("venue_id", venue.venueId).in(by, batch);
    const rows = z.array(rowSchema).safeParse(data);
    if (error || !rows.success) throw new SetupUnavailable(false, { cause: error ?? rows.error });
    for (const row of rows.data) {
      const wine = listedWineSchema.safeParse({ packageId: row.package_id, producer: row.producer_name, wine: row.wine_name, vintageKind: row.vintage_kind,
        vintageYear: row.vintage_year, packageKind: row.package_kind, volumeMl: row.volume_ml });
      if (!wine.success || row.business_id !== venue.businessId || row.venue_id !== venue.venueId || !batch.includes(row[by])) throw new SetupUnavailable(false);
      found.push({ ...wine.data, approvalId: row.approval_id });
    }
  }
  return found;
}
