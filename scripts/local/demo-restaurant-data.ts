// The made-up restaurant `pnpm demo:restaurant provision` builds (docs/runbooks/local-stack.md).
// Every name here is invented: no real producer, wine, supplier or person. Plain data
// only, so the plan can be checked without a database (src/test/contracts/demo-restaurant-command.test.ts).
import type { AccessRole, WineLine } from "../../src/domains/setup/onboarding-contract";
import type { AssertionRequest } from "../../src/domains/pilot/advice/contract";

type Facts = AssertionRequest["command"]["facts"];
export type DemoPlace = (typeof DEMO_RESTAURANT.places)[number];
export type DemoWine = {
  key: string; line: WineLine;
  /** Cost of one bottle in cents. */
  costMinor: number;
  facts: Facts;
};

export const DEMO_RESTAURANT = {
  businessName: "Larkfield House",
  venueName: "Dining room",
  places: ["Cellar", "Bar fridge", "Wine wall"],
} as const;

/** The people the demo signs in as. The owner creates the restaurant; the others are given access by the owner. */
export const DEMO_STAFF: readonly { person: DemoPerson; role: AccessRole }[] = [
  { person: "manager", role: "manager" },
  { person: "receiver", role: "receiver" },
  { person: "server", role: "server" },
];
export const DEMO_PEOPLE = ["owner", "manager", "receiver", "server"] as const;
export type DemoPerson = (typeof DEMO_PEOPLE)[number];

const wine = (
  key: string, producer: string, name: string, vintage: number | "NV", costMinor: number,
  facts: [string[], Facts["style"], Facts["sweetness"], Facts["body"]], volumeMl = 750,
): DemoWine => ({
  key, costMinor,
  line: vintage === "NV"
    ? { producer, wine: name, vintageKind: "non_vintage", volumeMl }
    : { producer, wine: name, vintageKind: "year", vintageYear: vintage, volumeMl },
  facts: { grapes: facts[0], style: facts[1], sweetness: facts[2], body: facts[3] },
});

export const DEMO_WINES: readonly DemoWine[] = [
  wine("fizz", "Maison Aubrevel", "Brut Réserve", "NV", 3150, [["Chardonnay", "Pinot Noir"], "sparkling", "dry", "medium"]),
  wine("fizz-magnum", "Maison Aubrevel", "Brut Réserve", "NV", 6900, [["Chardonnay", "Pinot Noir"], "sparkling", "dry", "medium"], 1500),
  wine("sauvignon", "Quillmere Estate", "Sauvignon Blanc", 2024, 1180, [["Sauvignon Blanc"], "white", "dry", "light"]),
  wine("chardonnay", "Harrow & Finch", "Hillside Chardonnay", 2022, 1890, [["Chardonnay"], "white", "dry", "full"]),
  wine("riesling", "Weingut Sonnentor", "Schiefer Riesling", 2023, 1425, [["Riesling"], "white", "off_dry", "light"]),
  wine("albarino", "Adega Brisamar", "Albariño", 2023, 1260, [["Albariño"], "white", "dry", "light"]),
  wine("rose", "Mas des Cigalines", "Rosé", 2024, 1090, [["Grenache", "Cinsault"], "rose", "dry", "light"]),
  wine("pinot", "Tarnbeck Vineyards", "Pinot Noir", 2021, 2240, [["Pinot Noir"], "red", "dry", "light"]),
  wine("sangiovese", "Podere Vallorsa", "Rosso di Collina", 2020, 1575, [["Sangiovese"], "red", "dry", "medium"]),
  wine("cabernet", "Stonewick Cellars", "Cabernet Sauvignon", 2019, 2780, [["Cabernet Sauvignon", "Merlot"], "red", "dry", "full"]),
  wine("malbec", "Finca Altomira", "Malbec", 2022, 1340, [["Malbec"], "red", "dry", "full"]),
  wine("syrah", "Domaine Corvissac", "Vieilles Pierres", 2020, 2415, [["Syrah"], "red", "dry", "full"]),
  wine("nebbiolo", "Cascina Bellorio", "Nebbiolo", 2018, 3960, [["Nebbiolo"], "red", "dry", "full"]),
  wine("chenin", "Clos Marivet", "Chenin Sec", 2021, 1730, [["Chenin Blanc"], "white", "dry", "medium"]),
  wine("tempranillo", "Bodega Oterra", "Tinto Reserva", 2017, 2095, [["Tempranillo"], "red", "dry", "medium"]),
  wine("burgundy", "Domaine Verchaux", "Les Petites Combes", 2020, 5480, [["Pinot Noir"], "red", "dry", "medium"]),
  wine("dessert", "Clos Marivet", "Vendange Tardive", 2018, 2650, [["Chenin Blanc"], "white", "sweet", "full"], 375),
  wine("port", "Quinta do Salgueiral", "Ruby Reserve", "NV", 1620, [["Touriga Nacional"], "fortified", "sweet", "full"]),
];

export type DemoDelivery = {
  by: "manager" | "receiver"; reference: string;
  lines: readonly { wine: string; bottles: number; putAway?: DemoPlace }[];
};
/** The receiver has no cost access, so only the manager's deliveries carry costs. */
export const DEMO_DELIVERIES: readonly DemoDelivery[] = [
  { by: "manager", reference: "Northgate Wine Supply, invoice 20418", lines: [
    { wine: "fizz", bottles: 12, putAway: "Bar fridge" }, { wine: "fizz-magnum", bottles: 2, putAway: "Cellar" },
    { wine: "sauvignon", bottles: 12, putAway: "Bar fridge" }, { wine: "chardonnay", bottles: 6, putAway: "Bar fridge" },
    { wine: "pinot", bottles: 12, putAway: "Wine wall" }, { wine: "cabernet", bottles: 6, putAway: "Wine wall" },
  ] },
  { by: "manager", reference: "Calder & Rowe Imports, invoice 7731", lines: [
    { wine: "riesling", bottles: 6, putAway: "Bar fridge" }, { wine: "sangiovese", bottles: 12, putAway: "Wine wall" },
    { wine: "syrah", bottles: 6, putAway: "Cellar" }, { wine: "nebbiolo", bottles: 3, putAway: "Cellar" },
    { wine: "burgundy", bottles: 3, putAway: "Cellar" }, { wine: "tempranillo", bottles: 6, putAway: "Cellar" },
    { wine: "dessert", bottles: 6, putAway: "Bar fridge" }, { wine: "port", bottles: 3, putAway: "Wine wall" },
  ] },
  { by: "receiver", reference: "Northgate Wine Supply, delivery note 20455", lines: [
    { wine: "albarino", bottles: 6, putAway: "Bar fridge" }, { wine: "rose", bottles: 6, putAway: "Bar fridge" },
    { wine: "malbec", bottles: 6 }, { wine: "chenin", bottles: 6 },
  ] },
];

export type DemoServiceStep =
  /** `sold`: a sale recorded at the till for this pour, matched to it or left for someone to match. */
  | { kind: "pour"; ml: number; sold?: "matched" | "unmatched" }
  | { kind: "waste"; ml: number; reason: string }
  /** Puts back the pour or waste just before it. */
  | { kind: "undo" }
  | { kind: "close" };
export type DemoBottle = { wine: string; preservation: "coravin" | "argon" | "vacuum" | "none"; steps: readonly DemoServiceStep[] };

const glass = (sold?: "matched" | "unmatched"): DemoServiceStep => ({ kind: "pour", ml: 150, ...(sold ? { sold } : {}) });
export const DEMO_SERVICE: readonly DemoBottle[] = [
  { wine: "sauvignon", preservation: "vacuum", steps: [glass("matched"), glass("matched"), glass("matched"), glass("matched"), glass("matched"), { kind: "close" }] },
  { wine: "sauvignon", preservation: "vacuum", steps: [glass("matched"), glass("unmatched")] },
  { wine: "fizz", preservation: "none", steps: [{ kind: "pour", ml: 125, sold: "matched" }, { kind: "pour", ml: 125, sold: "matched" }, { kind: "waste", ml: 60, reason: "Overflowed when poured" }] },
  { wine: "chardonnay", preservation: "vacuum", steps: [glass("matched"), glass(), { kind: "undo" }] },
  { wine: "rose", preservation: "none", steps: [glass("matched"), glass("matched")] },
  { wine: "pinot", preservation: "argon", steps: [glass("matched"), glass("unmatched"), glass()] },
  { wine: "sangiovese", preservation: "vacuum", steps: [glass("matched"), { kind: "waste", ml: 30, reason: "Taste for a guest" }] },
  { wine: "nebbiolo", preservation: "coravin", steps: [{ kind: "pour", ml: 75, sold: "matched" }] },
  { wine: "dessert", preservation: "vacuum", steps: [{ kind: "pour", ml: 75, sold: "matched" }] },
];

/** What a plan leaves behind: bottles received, still sealed, and left in each opened bottle. */
export function demoTotals() {
  const received = DEMO_DELIVERIES.flatMap((delivery) => delivery.lines).reduce((sum, line) => sum + line.bottles, 0);
  const remaining = DEMO_SERVICE.map((bottle) => {
    let left = DEMO_WINES.find((item) => item.key === bottle.wine)?.line.volumeMl ?? 0;
    let last = 0;
    for (const step of bottle.steps) {
      if (step.kind === "undo") { left += last; last = 0; }
      else if (step.kind !== "close") { left -= step.ml; last = step.ml; }
    }
    return left;
  });
  return { received, opened: DEMO_SERVICE.length, sealed: received - DEMO_SERVICE.length, remaining };
}
