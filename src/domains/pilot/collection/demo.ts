import { z } from "zod";
import type { DemoSoFar, DemoStep } from "@/lib/pilot/demo";
import { collectionIdSchema, type CollectionCommand } from "./contract";

const receipt = z.object({ receipt: z.object({ packageId: collectionIdSchema, locationId: collectionIdSchema, bottleIds: z.array(collectionIdSchema) }).partial() });
const told = ({ answerTo }: DemoSoFar, step: string) => receipt.parse(answerTo(`collection/${step}`)).receipt;
/** What later steps use of Mira's cellar: a wine of hers, the place with the rack, and the bottles that one delivery brought. */
export const demoPackage = (soFar: DemoSoFar, step: "hill_red" | "lantern_white") => told(soFar, step).packageId!;
export const demoPlace = (soFar: DemoSoFar) => told(soFar, "cellar").locationId!;
export const demoBottles = (soFar: DemoSoFar, step: "one_red" | "twelve_reds" | "three_whites") => told(soFar, step).bottleIds!;

const agreed = { consent: true, consentVersion: "collection-v1" } as const;
const wine = (producerName: string, wineName: string, vintageYear: number): DemoStep<CollectionCommand>["command"] => () =>
  ({ version: 1, kind: "identity", producerName, wineName, vintageKind: "year", vintageYear, volumeMl: 750, rights: "owner-created", ...agreed, sourceRef: "Typed from the label" });

/** Mira's own cellar. The wine comes first: that is where a person agrees to keep a collection. */
export const demo: DemoStep<CollectionCommand>[] = [
  { name: "hill_red", by: "mira", command: wine("Tolland Hill", "Hill Red", 2019) },
  { name: "lantern_white", by: "mira", command: wine("Farrow and Quill", "Lantern White", 2022) },
  { name: "cellar", by: "mira", command: () => ({ version: 1, kind: "location", name: "Under the stairs", parentLocationId: null, locationKind: "personal_cellar" }) },
  { name: "kitchen", by: "mira", command: () => ({ version: 1, kind: "location", name: "Kitchen", parentLocationId: null, locationKind: "personal_cellar" }) },
  {
    name: "one_red", by: "mira",
    command: (soFar) => ({ version: 1, kind: "add", packageId: demoPackage(soFar, "hill_red"), packageCount: 1, locationId: told(soFar, "kitchen").locationId!, ...agreed, sourceRef: "One to try before the case" }),
  },
  { name: "one_red_moved", by: "mira", command: (soFar) => ({ version: 1, kind: "move", bottleId: demoBottles(soFar, "one_red")[0], locationId: demoPlace(soFar), expectedVersion: 0 }) },
  {
    name: "twelve_reds", by: "mira",
    command: (soFar) => ({ version: 1, kind: "add", packageId: demoPackage(soFar, "hill_red"), packageCount: 12, locationId: demoPlace(soFar), ...agreed, sourceRef: "One case, bought at the cellar door" }),
  },
  {
    name: "three_whites", by: "mira",
    command: (soFar) => ({ version: 1, kind: "add", packageId: demoPackage(soFar, "lantern_white"), packageCount: 3, locationId: demoPlace(soFar), ...agreed, sourceRef: "A present" }),
  },
];
