import { createFakeStorage, type Cellar, type FakeStorage } from "./fake";
import type { StorageCommand, StoragePort, StoredBottle } from "./port";

/**
 * Invented racks and bottles for a development server that a person started with the fakes switch. Each cellar is filled the
 * first time it is asked for, and everything is gone when the server stops. Never loaded anywhere else.
 */

type Wine = Omit<StoredBottle, "bottleId" | "packageId">;
const wine = (producerName: string, wineName: string, vintageYear: number | null, volumeMl = 750): Wine =>
  ({ producerName, wineName, vintageKind: vintageYear === null ? "non_vintage" : "year", vintageYear, volumeMl });
const row = (columns: number, more: { holds?: number; pile?: boolean; missing?: number[]; height?: number } = {}) => ({ columns, holds: 1, pile: false, missing: [], height: 10, ...more });

async function fill(world: FakeStorage, cellar: Cellar): Promise<void> {
  const port = world.reader(cellar.accountId);
  async function run(command: StorageCommand): Promise<string> {
    const answer = await port.run({ version: 1, ...cellar, operationKey: crypto.randomUUID(), command });
    if (!answer.ok) throw new Error(answer.refusal);
    return answer.value.unitId;
  }
  const kitchen = await world.addPlace(cellar, "Kitchen");
  const downstairs = await world.addPlace(cellar, "Cellar");
  const wall = await world.addPlace(cellar, "Back wall", downstairs);
  const add = async (placeId: string, wines: [Wine, number][]) => (await Promise.all(wines.map(([one, many]) => world.addBottles(cellar, placeId, one, many)))).flat();

  const inKitchen = await add(kitchen, [[wine("Domaine Exemple", "Vieilles Vignes", 2019), 9], [wine("Bodega Ejemplo", "Reserva", 2016), 8], [wine("Weingut Beispiel", "Riesling Trocken", 2022), 12]]);
  const rack = await run({ kind: "create_unit", name: "Kitchen rack", look: "rack", placeId: kitchen, photo: null, rows: [row(8), row(8), row(8), row(8, { missing: [4, 5] }), row(8), row(3, { height: 16 })] });
  await run({
    kind: "arrange", unitId: rack, expectedVersion: 1,
    moves: inKitchen.slice(0, 22).map((bottleId, index) => ({ bottleId, from: null, to: { row: 1 + Math.floor(index / 8), column: 1 + (index % 8), place: 1 } })),
  });

  const onWall = await add(wall, [[wine("Château Exemple", "Grand Vin", 2015), 14], [wine("Cantina Esempio", "Rosso Riserva", 2018), 11], [wine("Maison Exemple", "Brut", null, 1500), 3]]);
  const bins = await run({ kind: "create_unit", name: "Diamond bins", look: "diamond", placeId: wall, photo: null, rows: [row(3, { holds: 12, pile: true }), row(3, { holds: 12, pile: true })] });
  await run({
    kind: "arrange", unitId: bins, expectedVersion: 1,
    moves: onWall.slice(0, 25).map((bottleId, index) => ({ bottleId, from: null, to: { row: 1, column: index < 11 ? 1 : index < 14 ? 2 : 3, place: null } })),
  });
  await run({ kind: "create_unit", name: "Tall fridge", look: "fridge", placeId: downstairs, photo: null, rows: [row(6, { holds: 2 }), row(6, { holds: 2 }), row(6, { holds: 2 }), row(5, { height: 14 })] });
}

/** Kept on `globalThis`, because the development server loads this file again after every change. */
type Kept = { world: FakeStorage; cellars: Map<string, Promise<void>> };
const kept = globalThis as typeof globalThis & { terroirStorageDemo?: Kept };

/** The port for one signed-in account, once this cellar of theirs is filled. */
export async function demoStorage(cellar: Cellar): Promise<StoragePort> {
  const { world, cellars } = kept.terroirStorageDemo ??= { world: createFakeStorage(), cellars: new Map() };
  if (!cellars.has(cellar.tenantId)) cellars.set(cellar.tenantId, world.addCellar(cellar.accountId, cellar.tenantId).then(() => fill(world, cellar)));
  await cellars.get(cellar.tenantId);
  return world.reader(cellar.accountId);
}
