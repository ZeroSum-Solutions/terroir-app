import type { VintageKind } from "./ports";

type Named = { producerName: string; wineName: string; vintageKind: VintageKind; vintageYear: number | null; volumeMl: number };

/** "Producer · Wine · 2019 · 750 ml", the same reading as the pilot screens. */
export function wineLabel(identity: Named): string {
  const vintage = identity.vintageKind === "year" && identity.vintageYear !== null ? String(identity.vintageYear)
    : identity.vintageKind === "non_vintage" ? "NV" : "vintage unknown";
  return [identity.producerName, identity.wineName, vintage, `${identity.volumeMl} ml`]
    .filter((part) => part.length > 0).join(" · ");
}
