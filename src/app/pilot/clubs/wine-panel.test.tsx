import { describe, expect, it, vi } from "vitest";

import { cleanup, mount } from "@/test/render";

import { ana, bo, comeBack, focused, holdBack, isRead, link, noAnswer, press, section, settle } from "./clubs-test-helpers";
import { details, eachTastingTest, red } from "./event/event-test-helpers";
import { WinePanel } from "./wine-panel";

vi.mock("next/navigation", async () => (await import("./clubs-test-helpers")).navigation);
const here = eachTastingTest();

const open = async (accountId: string | null = bo, editionId: string | null = null) => {
  here.server.signedIn = accountId;
  const page = await mount(<WinePanel wineId={red.wineId} editionId={editionId} accountId={accountId} />);
  await settle();
  return page;
};
const rows = () => [...section("At tastings")?.querySelectorAll("li") ?? []].map((one) => one.textContent);

describe("tastings on a wine's page", () => {
  it("lists the tastings that have the wine, for a visitor too, each with a way to its page", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    await open(null);
    expect(rows()).toEqual(["Six reds from the DouroSun, Dec 27, 2026 · 7:00 PM · Ribeira0 of 2 seats taken"]);
    expect(link("Six reds")?.getAttribute("href")).toBe(`/pilot/clubs/event?id=${eventId}`);
  });

  it("names the vintage of each, also of two at one tasting, until one is chosen", async () => {
    const { server } = here, { eventId } = await here.tasting(), vintages = [2018, 2019].map((vintage) => ({ wineId: red.wineId, editionId: `00000000-0000-4000-8000-00000000${vintage}`, vintage }));
    for (const wine of vintages) server.clubs.addWine({ ...wine, producer: "Quinta de Exemplo", name: "Wine 1", style: null });
    await server.plan(ana, { kind: "save_wines", eventId, expectedVersion: 1, wines: vintages.map(({ wineId, editionId }) => ({ wine: { wineId, editionId } })) });
    await open();
    expect(rows().map((one) => one!.slice(-13)).sort()).toEqual(["Vintage: 2018", "Vintage: 2019"]);
    await cleanup();
    await open(bo, vintages[1].editionId);
    expect(rows()).toEqual([expect.stringMatching(/seats taken$/)]);
  });

  it("says nothing of a covered wine, of a tasting for the club, and of none", async () => {
    const { clubId, eventId } = await here.tasting({ blind: true });
    const page = await open();
    expect(page.textContent).toBe("");
    await here.pour(eventId);
    const other = await here.server.plan(ana, { kind: "plan_event", clubId, ...details, audience: "club" });
    await here.pour(other.eventId);
    await comeBack();
    expect(page.textContent).toBe("");
    await here.server.run(bo, { kind: "join_club", clubId });
    await comeBack();
    expect(rows()).toHaveLength(1);
  });

  it("can be read again after no answer, and is silent while tastings aren't ready", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    here.server.nextRead = [noAnswer()];
    const page = await open();
    expect(section("At tastings")?.textContent).toContain("We couldn’t load this.");
    const answer = holdBack(isRead("wine_events"));
    await press("Try again");
    expect([section("At tastings")?.textContent, focused()]).toEqual(["At tastingsLoading…", "At tastings"]);
    await answer();
    expect(rows()).toHaveLength(1);
    here.server.hasTastings = false;
    await comeBack();
    expect(page.textContent).toBe("");
  });
});
