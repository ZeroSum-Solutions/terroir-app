import { act } from "react";

import type { Address, NewRow } from "@/domains/pilot/storage/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { click } from "@/test/render";
import { button, command, plainRow, pretendStorage, settle } from "../storage-test-helpers";

const wine = (wineName: string) => ({ producerName: "Test producer", wineName, vintageKind: "year" as const, vintageYear: 2019, volumeMl: 750 });
export const RED = "Test producer, Red 2019";
export const WHITE = "Test producer, White 2019";
export const at = (row: number, column: number, place: number | null = 1) => ({ row, column, place });

/**
 * A rack with nothing in it, and in its place three bottles of one wine and two of another. Row 1 has four openings for one bottle,
 * row 2 two openings for two, and row 3 one pile of three.
 */
export async function testRack() {
  const server = await pretendStorage();
  const kitchen = await server.world.addPlace(server.cellar, "Test kitchen");
  const red = await server.world.addBottles(server.cellar, kitchen, wine("Red"), 3);
  const white = await server.world.addBottles(server.cellar, kitchen, wine("White"), 2);
  const rows = [plainRow, { ...plainRow, columns: 2, holds: 2 }, { ...plainRow, columns: 1, holds: 3, pile: true }];
  const unitId = await command(server, { kind: "create_unit", name: "Test rack", look: "rack", placeId: kitchen, photo: null, rows });
  let version = 1;
  return {
    server, kitchen, red, white, unitId, wine,
    query: String(new URLSearchParams({ tenantId: server.cellar.tenantId, id: unitId })),
    /** Another phone gives one bottle a slot, moves it, or takes it out. */
    put: (bottleId: string, to: Address | null, from: Address | null = null) =>
      command(server, { kind: "arrange", unitId, expectedVersion: version, moves: [{ bottleId, from: from && { unitId, ...from }, to }] }),
    /** Another phone changes the rows. `from` says which old row each one was. */
    async change(now: (typeof rows[number] & { from: number | null })[], takesOut = 0) {
      const next: NewRow[] = now.map(({ from, ...row }) => ({ ...row, from: from === null ? null : { row: from, shift: 0 } }));
      await command(server, { kind: "change_unit", unitId, expectedVersion: version, name: "Test rack", look: "rack", placeId: kitchen, photo: null, rows: next, takesOut });
      version += 1;
    },
    rows,
    /** Which bottle is where, as it is saved. */
    async saved(): Promise<[string, Address][]> {
      const read = await server.world.reader(server.cellar.accountId).read({ view: "unit", tenantId: server.cellar.tenantId, id: unitId });
      if (!read.ok) throw new Error(read.refusal);
      return read.value.bottles.map(({ bottle, row, column, place }) => [bottle.bottleId, { row, column, place }]);
    },
  };
}

/** What is said after a sheet closes comes a moment later. */
export const quiet = () => act(async () => { await new Promise((done) => setTimeout(done, 80)); });
export async function press(words: string) { await click(button(words)); await settle(); await quiet(); }
export async function pressNamed(label: string) {
  const found = document.querySelector(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`No button named “${label}”`);
  await click(found);
  await settle();
  await quiet();
}
export const opening = (named: string) => document.querySelector<HTMLButtonElement>(`button[data-opening="${named}"]`)!;
export async function pressSlot(named: string) { await click(opening(named)); await settle(); await quiet(); }
export const sheet = () => document.querySelector("dialog");
/** What the live regions say. */
export const status = () => [...document.querySelectorAll('[role="status"]')].map((one) => one.querySelector("p")?.textContent ?? one.textContent).filter(Boolean);
export const inSheet = () => [...sheet()!.querySelectorAll("li p")].map((one) => one.textContent);
/** Leaving the tab and coming back. */
export async function comeBack() { await act(async () => requestPilotVisibilityCheck()); await settle(); await quiet(); }
