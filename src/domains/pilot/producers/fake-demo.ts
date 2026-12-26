import { FakeProducers } from "./fake";
import type { ProducerCommand, ProducerResult } from "./port";

/** Invented producers for a development server that serves fakes. None of them exists. */
const HOUSES: [name: string, country: string, wines: string[]][] = [
  ["Bodega Ejemplo", "ES", ["Tinto de Prueba", "Blanco de Prueba"]], ["Cantina d’Esempio", "IT", ["Rosso di Prova"]], ["Domaine de l’Exemple", "FR", ["Cuvée d’Essai"]],
  ["Example Hill Estate", "AU", []], ["Quinta do Exemplo", "PT", ["Tinto de Teste"]], ["Weingut Beispiel", "DE", ["Probe Riesling"]], ["Κτήμα Παράδειγμα", "GR", []],
];

export async function makeDemo(world = new FakeProducers()): Promise<FakeProducers> {
  const run = async (accountId: string, command: ProducerCommand): Promise<ProducerResult> => {
    const answer = await world.as(accountId).run({ version: 1, accountId, operationKey: crypto.randomUUID(), command });
    if (!answer.ok) throw new Error(answer.refusal);
    return answer.value;
  };
  const [ines, moderator] = [await world.join("ines_example"), await world.join("moderator_example")];
  await world.setStanding(moderator.accountId, { moderator: true });
  for (const [name, country, wines] of HOUSES) {
    const { pageId } = await run(ines.accountId, { kind: "add_page", name, country });
    for (const wine of wines) await world.addWine(name, wine);
    if (name !== HOUSES[0][0]) continue;
    const { claimId } = await run(ines.accountId, { kind: "claim", pageId, statement: "I make the wine here." });
    await run(moderator.accountId, { kind: "decide_claim", claimId: claimId!, accept: true, note: "An invented claim.", claimsSeen: 1 });
    await run(ines.accountId, {
      kind: "save_page", pageId, expectedVersion: 1, name, region: "Valle de Muestra",
      about: "An invented house with invented vines.\nWe pick by hand, press slowly and wait.",
    });
  }
  return world;
}

type Demo = { world: FakeProducers; met: Set<string> };
const kept = globalThis as { producersDemo?: Promise<Demo> };
/**
 * One world for as long as the server runs, also when a changed file is loaded again. `accountId` is the member who asks, and
 * null for a visitor. Somebody new joins under an invented name.
 */
export async function producersDemo(accountId: string | null): Promise<FakeProducers> {
  const { world, met } = await (kept.producersDemo ??= makeDemo().then((made) => ({ world: made, met: new Set<string>() })));
  if (accountId !== null && !met.has(accountId)) {
    met.add(accountId);
    await world.join(`guest_${met.size}`, accountId);
  }
  return world;
}
