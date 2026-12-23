import type { CustodyScope } from "@/domains/custody/contract";
import type { LocatedBottle } from "@/domains/custody/stock-read";
import type { ScreenEntity } from "@/lib/pilot/assistant-entity";
import { vintageWord } from "./service-words";

const words = (row: LocatedBottle) => [row.identity.wineName, vintageWord(row.identity), row.locationLabel].join(", ");

/** The chosen bottle as Ask Terroir names it. Its reference is added when another bottle here has the same words. */
export function bottleToAskAbout(scope: CustodyScope, chosen: LocatedBottle, bottles: readonly LocatedBottle[], refText: (bottleId: string) => string): ScreenEntity {
  const { bottleId } = chosen.bottle, label = words(chosen);
  const shared = bottles.some((row) => row.bottle.bottleId !== bottleId && words(row) === label);
  return { businessId: scope.tenantId, venueId: scope.venueId, kind: "bottle", id: bottleId, label: shared ? `${label}, bottle ${refText(bottleId)}` : label };
}
