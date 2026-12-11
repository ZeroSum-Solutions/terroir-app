import type { PreviewWine } from "@/components/terroir-ui/wine-card";
import type { PhysicalBottle } from "@/domains/custody/physical-command";

/** Fictional records for the public design preview. Never inventory or catalog facts. */
export const SAMPLE_WINES: PreviewWine[] = [
  { id: "sample-1", producer: "Meridian Estate", name: "Coastal Chardonnay", vintage: "2022", region: "Sample Coast", format: "750 ml", location: "Cool room · Shelf A · Slot 1", quantity: 6, style: "White", meal: "fish", occasion: "dinner" },
  { id: "sample-2", producer: "Northline Cellars", name: "Hillside Pinot Noir", vintage: "2021", region: "Sample Hills", format: "750 ml", location: "Main cellar · Shelf A · Slot 3", quantity: 4, style: "Red", meal: "pasta", occasion: "weekend" },
  { id: "sample-3", producer: "Stillwater House", name: "Reserve Brut", vintage: "NV", region: "Sample Valley", format: "750 ml", location: "Cool room · Shelf B · Slot 3", quantity: 3, style: "Sparkling", meal: "fish", occasion: "celebration" },
];

/** Isolated physical examples for this visit's source-only service rehearsal. */
export const SAMPLE_SERVICE_SCOPE = {
  actorId: "00000000-0000-4000-8000-000000000011",
  tenantId: "00000000-0000-4000-8000-000000000012",
  venueId: "00000000-0000-4000-8000-000000000013",
};
export const SAMPLE_SERVICE_BOTTLES: { label: string; sampleLocation: string; bottle: PhysicalBottle }[] = [
  {
    label: "Sample bottle A", sampleLocation: "Cool room · Shelf A · Slot 1",
    bottle: {
      tenantId: SAMPLE_SERVICE_SCOPE.tenantId, venueId: SAMPLE_SERVICE_SCOPE.venueId,
      bottleId: "00000000-0000-4000-8000-000000000101",
      lotId: "00000000-0000-4000-8000-000000000201",
      wineId: "00000000-0000-4000-8000-000000000301",
      capturedCapacityMl: 750, remainingMl: 750, stateVersion: 0, status: "sealed",
    },
  },
  {
    label: "Sample bottle B", sampleLocation: "Cool room · Shelf A · Slot 2",
    bottle: {
      tenantId: SAMPLE_SERVICE_SCOPE.tenantId, venueId: SAMPLE_SERVICE_SCOPE.venueId,
      bottleId: "00000000-0000-4000-8000-000000000102",
      lotId: "00000000-0000-4000-8000-000000000202",
      wineId: "00000000-0000-4000-8000-000000000301",
      capturedCapacityMl: 750, remainingMl: 200, stateVersion: 0, status: "open",
    },
  },
];

export function filterSampleWines(query: string): PreviewWine[] {
  const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const term = normalize(query.trim());
  return SAMPLE_WINES.filter((wine) => normalize(`${wine.producer} ${wine.name} ${wine.vintage} ${wine.region} ${wine.location} ${wine.style}`).includes(term));
}
