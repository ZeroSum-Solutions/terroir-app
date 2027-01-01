import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cleanup, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import { actorOf, ana, button, comeBack, fill, isKept, leave, press, pretendBottles, RACK, settle, TINTO, uuid } from "./bottles-test-helpers";

const [WINE, EDITION, CELLAR] = [uuid(300), uuid(301), uuid(900)];
let server: ReturnType<typeof pretendBottles>;
beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

async function open(bottleId: string, tenantId: string | null = CELLAR) {
  await mount(<BottleHistory bottleId={bottleId} tenantId={tenantId} />);
  await settle();
}
/** The links beside what the bottle is, without the way back to the collection. */
const ways = () => [...document.querySelectorAll("header a")].map((link) => [link.textContent, link.getAttribute("href")]);

describe("from a bottle to the pages that know it", () => {
  it("goes to its slot, in the collection that the person came from, and to its wine in its own vintage", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, page: { wineId: WINE, editionId: EDITION } });
    server.bottles.put(bottle, RACK);
    await open(bottle);
    const slot = ["Show its slot", `/pilot/storage/unit?tenantId=${CELLAR}&id=${RACK.unitId}&bottle=${bottle}`];
    expect(ways()).toEqual([slot, ["Open the wine’s page", `/pilot/wines?id=${WINE}&edition=${EDITION}`]]);
    await cleanup();
    await open(bottle, null);
    expect(ways()[0]).toEqual(["Show its slot", `/pilot/storage/unit?id=${RACK.unitId}&bottle=${bottle}`]);
  });

  it("goes to the wine as a whole while its page doesn't have the vintage", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, page: { wineId: WINE, editionId: null } });
    await open(bottle);
    expect(ways()).toEqual([["Open the wine’s page", `/pilot/wines?id=${WINE}`]]);
  });

  it("offers nothing for a bottle without a slot and without a wine page", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), TINTO);
    await open(bottle);
    expect(ways()).toEqual([]);
    // No empty row either.
    expect([...document.querySelectorAll("header p")].every((one) => one.textContent)).toBe(true);
  });

  it("has no slot any more once the bottle is opened or moved, and keeps the wine", async () => {
    const [bottle, other] = server.bottles.add(actorOf(ana), { ...TINTO, count: 2, page: { wineId: WINE, editionId: null } });
    for (const one of [bottle, other]) server.bottles.put(one, RACK);
    await open(bottle);
    await press("Open it");
    await press("Open it");
    expect(ways().map(([words]) => words)).toEqual(["Open the wine’s page"]);
    await cleanup();
    await open(other);
    expect(ways()).toHaveLength(2);
    server.bottles.put(other, null);
    await comeBack();
    expect(ways()).toHaveLength(1);
  });

  it("keeps the focus on the link when the bottle is in another rack by then", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), TINTO);
    server.bottles.put(bottle, RACK);
    await open(bottle);
    document.querySelector<HTMLElement>("header a")!.focus();
    server.bottles.put(bottle, { ...RACK, unitId: uuid(23), unitName: "Fridge" });
    await comeBack();
    expect([document.activeElement?.textContent, document.activeElement?.getAttribute("href")?.includes(`id=${uuid(23)}`)]).toEqual(["Show its slot", true]);
  });

  it("keeps the person on the page while a form is open with something in it", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), { ...TINTO, page: { wineId: WINE, editionId: null } });
    await server.run(ana, { kind: "open", bottleId: bottle, expectedVersion: 0, preservation: "none" });
    await open(bottle);
    const link = document.querySelector("header a")!;
    await press("Pour");
    await fill({ amount: "125" });
    expect([await isKept(link), button("Cancel") !== undefined]).toEqual([true, true]);
  });
});
