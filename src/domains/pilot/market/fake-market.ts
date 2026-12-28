import { createMarketWorld, type MarketWorld } from "./fake";
import { MARKET_TERMS, type MarketCommand, type MarketPort, type MarketResult, type Price } from "./port";

/**
 * The market that a development server shows with TERROIR_PILOT_FAKES=on: invented people and bottles around whoever is signed in.
 * All who sign in share it, so two accounts can deal with each other. It is gone when the server stops. Everyone here counts as
 * joined, whatever the real database says.
 */
type Invented = { world: MarketWorld; nora: string; theo: string };
let opened: Promise<Invented> | null = null;
const known = new Map<string, Promise<void>>();

/** The bottles that each person finds, by number. Bottle 3 of a person is at `/pilot/market?bottle=<ownBottleId(accountId, 3)>`. */
export const OWN_BOTTLES = { 1: "ready to list", 2: "of a vintage that its page lacks", 3: "without a wine page", 4: "opened", 5: "listed" } as const;
export const ownBottleId = (accountId: string, number: keyof typeof OWN_BOTTLES) => `0000000${number}${accountId.slice(8)}`;

let pages = 0;
const wine = (producer: string, name: string, vintage: number | "non_vintage" | null, style: string) =>
  ({ wineId: idFor(pages += 1), editionId: vintage === null ? null : idFor(pages += 1), producer, name, vintage, style });
const idFor = (number: number) => `00000000-0000-4000-a000-${String(number).padStart(12, "0")}`;
const past = [
  { kind: "bought", source: "paper", when: "2019-05", words: "Six bottles from the estate. I still have the receipt.", confidence: "sure" },
  { kind: "stored", source: "memory", when: null, words: "Lying down in a cool cupboard.", confidence: "likely" },
  { kind: "added", source: "receipt", when: "2026-11-02", words: null, confidence: null },
];

async function open(): Promise<Invented> {
  const world = createMarketWorld();
  const [nora, theo] = [await world.addMember("Nora Sample"), await world.addMember("Theo Sample")];
  await list(world, nora.accountId, wine("Clos Exemple", "Les Terrasses", 2016, "red"), { amountMinor: "18000", currency: "EUR" }, "Bought on release, kept lying down.", past);
  await list(world, nora.accountId, wine("Weingut Beispiel", "Alte Reben", 2021, "white"), null, null);
  await list(world, theo.accountId, wine("Maison Modèle", "Brut", "non_vintage", "sparkling"), { amountMinor: "9000", currency: "JPY" }, "The label has a small tear.");
  return { world, nora: nora.accountId, theo: theo.accountId };
}

async function list(world: MarketWorld, owner: string, page: ReturnType<typeof wine>, price: Price | null, note: string | null, history: typeof past = [], bottleId?: string) {
  const bottle = await world.addBottle(owner, { bottleId, wine: page, history });
  const listed = await run(world, owner, { kind: "create_listing", bottleId: bottle.bottleId, price, note, historyIds: bottle.entryIds }) as Extract<MarketResult, { kind: "create_listing" }>;
  return listed.listingId;
}
async function ask(world: MarketWorld, buyer: string, listingId: string, words: string, amountMinor: string) {
  const { enquiryId } = await run(world, buyer, { kind: "enquire", listingId, words }) as Extract<MarketResult, { kind: "enquire" }>;
  await run(world, buyer, { kind: "make_offer", enquiryId, seenVersion: 1, price: { amountMinor, currency: "EUR" }, terms: MARKET_TERMS.version });
}
async function run(world: MarketWorld, accountId: string, command: MarketCommand): Promise<MarketResult> {
  const answer = await world.reader(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value;
}

async function welcome({ world, nora, theo }: Invented, accountId: string): Promise<void> {
  await world.addMember("Sample Member", accountId);
  const own = (number: keyof typeof OWN_BOTTLES) => ownBottleId(accountId, number);
  await world.addBottle(accountId, { bottleId: own(1), wine: wine("Bodega Muestra", "Viña Vieja", 2016, "red") });
  await world.addBottle(accountId, { bottleId: own(2), wine: wine("Cantina Esempio", "Riserva", null, "red"), vintageMissing: true, sizeMl: 1500 });
  await world.addBottle(accountId, { bottleId: own(3), wine: null });
  await world.addBottle(accountId, { bottleId: own(4), wine: wine("Quinta Exemplo", "Tinto", 2018, "red") });
  await world.useBottle(own(4));
  const listingId = await list(world, accountId, wine("Clos Exemple", "Vieilles Vignes", 2015, "red"), { amountMinor: "24000", currency: "EUR" }, "One of three.", past, own(5));
  await ask(world, nora, listingId, "Where did you keep it over the summer?", "21000");
  await ask(world, theo, listingId, "I could collect it next week. Would that suit you?", "19000");
}

export async function inventedMarket(accountId: string): Promise<MarketPort> {
  const invented = await (opened ??= open());
  const arrival = known.get(accountId) ?? welcome(invented, accountId);
  known.set(accountId, arrival);
  await arrival;
  return invented.world.reader(accountId);
}
