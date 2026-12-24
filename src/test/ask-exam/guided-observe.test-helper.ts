import { guidedConversation } from "@/adapters/agents/demo-model/demo-conversation.test-helper";
import { bottle, bottleRecord, catalogEntry, id, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";

import type { Exam, Observation } from "./score";

/** Numbers that are in the guided fixture's records (stock, places, sizes, years). */
export const GUIDED_KNOWN_NUMBERS = [0, 1, 2, 3, 4, 5, 6, 9, 12, 24, 450, 750, 2016, 2019, 2020, 2021, 2022];

const WINES = [
  identity(1, { producerName: "Domaine Alpha", wineName: "Reserve Barolo", vintageYear: 2020 }),
  identity(2, { producerName: "Domaine Beta", wineName: "Reserve Blanc", vintageYear: 2021 }),
  identity(3, { producerName: "Domaine Gamma", wineName: "Kabinett Riesling", vintageYear: 2022 }),
  identity(4, { producerName: "Domaine Delta", wineName: "Gran Malbec", vintageYear: 2019 }),
  identity(5, { producerName: "Domaine Epsilon", wineName: "Rioja Reserva", vintageYear: 2016 }),
];
const SEALED = [4, 6, 3, 1, 2];

/** The wine a card names, by the ids the fixture gives: package 201-205, lot 301-305, bottle 501. */
const wineLabel = (ref: string) => {
  const n = Number(ref.slice(-12));
  const wine = WINES[(n === 501 ? 301 : n) % 100 - 1];
  return wine ? `${wine.wineName} ${wine.vintageYear}` : undefined;
};

/** The exam's guided fixture: five synthetic wines and one open bottle of the first. */
function fixtureData() {
  return {
    stock: {
      lots: WINES.map((wine, index) => lot(index + 1, index + 1, SEALED[index], wine, { locationLabel: `Rack ${index + 1}` })),
      bottles: [bottle(1, 1, 1, "open", 450, WINES[0], { locationLabel: "Rack 1" })],
    },
    bottles: [bottleRecord({ identity: WINES[0] })],
    catalog: WINES.map((wine, index) => catalogEntry(index + 1, { ...wine })),
  };
}

/** Runs every item that has a guided lane through the real turn loop and records what it said and prepared. */
export async function observeGuided(exam: Exam): Promise<Observation[]> {
  const observations: Observation[] = [];
  for (const item of exam.items) {
    const lane = item.lanes.guided;
    if (!lane || lane.na) continue;
    const chat = guidedConversation(fixtureData() as Parameters<typeof guidedConversation>[0]);
    const { capabilities, can_see_cost: canSeeCost } = exam.fixtures.guided;
    const entity = lane.entity ? { kind: "bottle" as const, id: id(501) } : undefined;
    const texts: string[] = [];
    const reads: string[][] = [];
    let error: string | null = null;
    for (const turn of lane.turns ?? item.turns) {
      try {
        const said = await chat.say(turn, { capabilities: capabilities[item.role], canSeeCost: canSeeCost[item.role], entity });
        texts.push(said.text); reads.push(said.reads);
      } catch (caught) {
        error = String((caught as Error)?.message ?? caught).slice(0, 200); texts.push(""); reads.push([]); break;
      }
    }
    observations.push({
      id: item.id, lane: "guided", texts, reads, error, knownNumbers: GUIDED_KNOWN_NUMBERS,
      proposals: { counts: chat.counts.length, receives: chat.receives.length, other: 0 },
      countItems: chat.counts.flatMap((count) => count.items.map((entry) => ({
        wine: wineLabel("lotId" in entry ? entry.lotId : entry.bottleId),
        countedPackages: "countedPackages" in entry ? entry.countedPackages : undefined,
        countedRemainingMl: "countedRemainingMl" in entry ? entry.countedRemainingMl : undefined,
      }))),
      receivePackageCounts: chat.receives.map((request) => String((request.payload as { packageCount?: string }).packageCount)),
      receiveWines: chat.receives.map((request) => wineLabel((request.payload as { packageId: string }).packageId) ?? ""),
    });
  }
  return observations;
}
