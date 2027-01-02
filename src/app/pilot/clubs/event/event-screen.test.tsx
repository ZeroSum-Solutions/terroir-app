import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import {
  alertText, ana, bo, buttons, comeBack, cy, focused, goTo, holdBack, isRead, link, loseAccount, noAnswer, press, refusal, router, said, section, settle, signIn, uuid,
} from "../clubs-test-helpers";
import { eachTastingTest, HOUR, red } from "./event-test-helpers";
import { EventScreen } from "./event-screen";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(eventId: string) {
  goTo(`/pilot/clubs/event?id=${eventId}`);
  const page = await mount(<main><EventScreen /></main>);
  await settle();
  return page;
}
const title = () => document.querySelector("h1")?.textContent;
const where = () => section("When and where")?.textContent;
const wines = () => [...document.querySelectorAll("ol li")].map((one) => one.textContent);
/** The same for a tasting that they can't see and for one that never was. */
const NO_TASTING = "We can't find that tasting. It may be private or taken down.";
const HINT = "If there is an address, it shows here to people who have a seat.";

describe("what the page shows", () => {
  it("shows a tasting with its club, its time as the clock there shows it, and its seats", async () => {
    const { clubId, eventId } = await here.tasting(), page = await open(eventId);
    expect(title()).toBe("Six reds from the Douro");
    expect(link("Tuesday Tasters")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${clubId}`);
    expect(where()).toBe(`When and whereSunday, December 27, 20267:00 PM to 9:00 PM, Lisbon timeRibeira${HINT}0 of 2 seats taken`);
    expect(page.textContent).toContain("Bring a glass.\n\nWe start on time.");
    expect(section("The wines")?.textContent).toBe("The winesNo wines are on the list yet.");
    expect(buttons()).toEqual(["Report"]);
  });

  it("names the day on which a long night ends", async () => {
    await open((await here.tasting({ startsLocal: "2026-12-31T22:30", minutes: 240, timeZone: "America/Argentina/Buenos_Aires", seats: null })).eventId);
    expect(where()).toContain("Thursday, December 31, 202610:30 PM to 2:30 AM on Friday, January 1, Buenos Aires time");
    expect(where()).toContain("0 people are coming");
  });

  it("shows the address to whoever has a seat and to organisers, and never to anybody else", async () => {
    const { clubId, eventId } = await here.tasting({ seats: 1 }, bo, cy);
    for (const who of [bo, cy]) await here.server.plan(who, { kind: "answer_event", eventId, coming: true });
    const page = await open(eventId);
    expect(where()).toContain("12 Example Street\nSecond floor");
    expect(where()).toContain("1 of 1 seat taken, 1 waiting");
    await signIn(here.server, cy);
    expect([where()?.includes(HINT), page.textContent?.includes("Example Street")]).toEqual([true, false]);
    await signIn(here.server, ana);
    expect(where()).toContain("12 Example Street");
    await here.put(clubId, bo);
    await signIn(here.server, bo);
    expect([where()?.includes(HINT), page.textContent?.includes("Example Street")]).toEqual([true, false]);
  });

  it("says that there is no address to somebody who would see it", async () => {
    const { eventId } = await here.tasting({ address: null }, bo);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    await open(eventId);
    expect(where()).toContain("There is no address yet.");
  });

  it("says when it has started and when it is over, and asks for no address then", async () => {
    const { eventId } = await here.tasting();
    here.server.time.now += 32 * HOUR;
    await open(eventId);
    expect(where()).toContain("This tasting has started.");
    here.server.time.now += HOUR;
    await comeBack();
    expect([where()?.includes("This tasting is over."), where()?.includes(HINT)]).toEqual([true, false]);
  });

  it("asks again when it starts and when it ends, because people can do other things then", async () => {
    const { eventId } = await here.tasting(), MINUTE = HOUR / 60;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await open(eventId);
      const asked = async (later: number) => {
        here.server.time.now += later;
        await act(async () => { vi.advanceTimersByTime(60_000); });
        await settle();
        return here.server.reads.filter((view) => view === "event").length;
      };
      expect([await asked(HOUR), await asked(29 * HOUR)]).toEqual([1, 1]);
      // At the start, and again in the next two minutes: this device may be ahead of the server.
      expect([await asked(HOUR), await asked(MINUTE), await asked(MINUTE), await asked(MINUTE), await asked(HOUR)]).toEqual([2, 3, 4, 4, 4]);
      expect([await asked(2 * HOUR), await asked(MINUTE)]).toEqual([5, 5]);
    } finally { vi.useRealTimers(); }
  });

  it("says that it is cancelled", async () => {
    const { eventId } = await here.tasting();
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(eventId);
    expect([where()?.includes("This tasting is cancelled."), where()?.includes(HINT)]).toEqual([true, false]);
  });

  it("gives a covered wine a number and no name, until an organiser shows it", async () => {
    const { eventId } = await here.tasting({ blind: true }, bo), [first] = await here.pour(eventId), page = await open(eventId);
    expect(wines()).toEqual(["1Covered", "2Covered"]);
    expect([page.innerHTML.includes("Quinta"), page.innerHTML.includes(red.wineId)]).toEqual([false, false]);
    expect(section("The wines")?.textContent).toContain("An organiser shows each wine when it’s time.");
    await here.server.plan(ana, { kind: "show_wines", eventId, pourIds: [first] });
    await comeBack();
    expect(wines()).toEqual(["1Quinta de Exemplo, Wine 1", "2Covered"]);
    expect(link("Quinta")?.getAttribute("href")).toBe(`/pilot/wines?id=${red.wineId}`);
    await signIn(here.server, ana);
    expect(wines()).toEqual(["1Quinta de Exemplo, Wine 1", "2Quinta de Exemplo, Wine 2Covered for everyone but organisersShow this wine"]);
  });

  it("promises to show nothing after a cancel", async () => {
    const { eventId } = await here.tasting({ blind: true }, bo);
    await here.pour(eventId);
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(eventId);
    const text = () => section("The wines")?.querySelector("h2 ~ p:not([role])")?.textContent;
    expect(text()).toBe("This tasting was cancelled, so its covered wines stay covered.");
    await signIn(here.server, ana);
    expect(text()).toBe("This tasting was cancelled, so its covered wines stay covered. Only organisers see which they are.");
  });

  it("tells a wine whose page was taken down from a covered one", async () => {
    const { eventId } = await here.tasting();
    await here.pour(eventId);
    here.server.clubs.wines.delete(`${red.wineId} `);
    await open(eventId);
    expect(wines()).toEqual(["1This wine’s page was taken down.", "2Quinta de Exemplo, Wine 2"]);
    expect(section("The wines")?.textContent).not.toContain("blind");
  });
});

describe("who can't see it", () => {
  const WAYS_ON = "All clubsIf you’re a member of Terroir and somebody else ended your place in that club in the last 30 days, you can still report this tasting.Report";
  const members = async () => (await here.tasting({ audience: "club" })).eventId, never = async () => uuid(999);

  it.each([["one for members of the club", members], ["one that never was", never]])("says the same of %s", async (_which, tasting) => {
    const page = await open(await tasting());
    expect([page.textContent, said(), focused()]).toEqual([`Tasting${NO_TASTING}${WAYS_ON}`, NO_TASTING, NO_TASTING]);
  });

  it.each([["one for members of the club", members], ["one that never was", never]])("tells a visitor to sign in, the same for %s", async (_which, tasting) => {
    here.server.signedIn = null;
    const eventId = await tasting(), page = await open(eventId);
    expect([page.textContent, buttons()]).toEqual([`Tasting${NO_TASTING}If you’re in the club that plans it, sign in to see it.Sign inAll clubs`, []]);
    expect(link("Sign in")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/clubs/event?id=${eventId}`)}`);
  });

  it("shows a visitor an open tasting without a report", async () => {
    here.server.signedIn = null;
    await open((await here.tasting()).eventId);
    expect([title(), buttons()]).toEqual(["Six reds from the Douro", []]);
  });

  it.each(["", "event-1"])("reads nothing for an address without a tasting (%j)", async (eventId) => {
    const page = await open(eventId);
    expect([page.textContent, here.server.reads]).toEqual(["TastingThis link doesn’t lead to a tasting.All clubs", []]);
  });
});

describe("when something goes wrong", () => {
  it("keeps the tasting beside a read without an answer, and reads it again", async () => {
    await open((await here.tasting()).eventId);
    here.server.nextRead = [noAnswer()];
    await comeBack();
    expect([title(), alertText()]).toEqual(["Six reds from the Douro", "We couldn’t load this. Check the connection, then try again."]);
    await press("Try again");
    expect([alertText(), focused()]).toEqual([null, "Six reds from the Douro"]);
  });

  it("takes it away once the person may not see it, address and all", async () => {
    const { clubId, eventId } = await here.tasting({ audience: "club" }, bo);
    await here.server.plan(bo, { kind: "answer_event", eventId, coming: true });
    const page = await open(eventId);
    expect(page.textContent).toContain("Example Street");
    await here.put(clubId, bo);
    await comeBack();
    expect([title(), said(), page.textContent?.includes("Example Street")]).toEqual(["Tasting", NO_TASTING, false]);
  });

  it("keeps the way to a report while it asks again", async () => {
    await open(uuid(999));
    const answer = holdBack(isRead("event"));
    await comeBack();
    expect(buttons()).toEqual(["Report"]);
    await answer();
    expect(said()).toBe(NO_TASTING);
  });

  it("hides what was for one person while nobody knows who is signed in", async () => {
    await open((await here.tasting()).eventId);
    loseAccount();
    await comeBack();
    expect(document.querySelector("h1")?.closest("[hidden]")).not.toBeNull();
  });

  it("says that this part isn't ready, as long as it isn't", async () => {
    here.server.hasTastings = false;
    const page = await open(uuid(70));
    expect(page.textContent).toBe("TastingThis part of Terroir is not ready yet.");
  });

  it("sends somebody without an age answer to give it", async () => {
    here.server.nextRead = [Response.json({ code: "age_needed", message: "Confirm your age first." }, { status: 403 })];
    await open((await here.tasting()).eventId);
    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("/pilot/age"));
    here.server.nextRead = [refusal("PEOPLE_AGE_NEEDED")];
    await comeBack();
    expect(link("Open your profile")).not.toBeNull();
  });
});
