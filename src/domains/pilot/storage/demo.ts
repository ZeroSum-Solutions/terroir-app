import type { DemoSoFar, DemoStep } from "@/lib/pilot/demo";
import { demoBottles, demoPlace } from "../collection/demo";
import { storageResultSchema, type Row, type StorageCommand } from "./port";

const shelf: Row = { columns: 4, holds: 1, pile: false, missing: [], height: 10 };
const rack = ({ answerTo }: DemoSoFar) => storageResultSchema.parse(answerTo("storage/stair_rack"));

/** Mira's rack of sixteen, with her case of reds in the three upper rows and the one to try below. The whites stay loose, so there is something to put away. */
export const demo: DemoStep<StorageCommand>[] = [
  { name: "stair_rack", by: "mira", command: (soFar) => ({ kind: "create_unit", name: "Stair rack", look: "rack", placeId: demoPlace(soFar), photo: null, rows: [shelf, shelf, shelf, shelf] }) },
  {
    name: "reds_in_the_rack", by: "mira",
    command: (soFar) => ({
      kind: "arrange", unitId: rack(soFar).unitId, expectedVersion: rack(soFar).unitVersion!,
      moves: [...demoBottles(soFar, "twelve_reds"), ...demoBottles(soFar, "one_red")].map((bottleId, at) => ({ bottleId, from: null, to: { row: Math.floor(at / 4) + 1, column: (at % 4) + 1, place: 1 } })),
    }),
  },
];
