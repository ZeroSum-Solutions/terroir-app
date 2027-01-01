import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { alertText, ana, bo, button, comeBack, crowd, cy, focused, goTo, holdBack, isRead, member, press, pressOn, refusal, section, settle, signIn, stopClock, uuid } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest, HOUR } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(eventId: string) {
  goTo(`/pilot/clubs/event?id=${eventId}`);
  await mount(<main><EventScreen /></main>);
  await settle();
}
const come = (who: string, eventId: string) => here.server.plan(who, { kind: "answer_event", eventId, coming: true });
const guests = (title = "Who is coming") => section(title)?.textContent ?? null;
/** The row button of one person. */
const named = (words: string) => document.querySelector<HTMLElement>(`button[aria-label="${words}"]`);
/** Ana runs it, and Bo has the only seat before Cy. */
async function full() {
  const { clubId, eventId } = await here.tasting({ seats: 1 }, bo, cy);
  await come(bo, eventId);
  await come(cy, eventId);
  return { clubId, eventId };
}

describe("who sees who is coming", () => {
  it("shows it to somebody who has a seat, and to nobody else", async () => {
    const { eventId } = await full();
    await open(eventId);
    expect(guests()).toBe("Who is comingBo @bo_test");
    for (const who of [cy, uuid(4), null]) {
      await signIn(here.server, who);
      expect(guests(), String(who)).toBeNull();
    }
    expect(here.server.reads.filter((view) => view === "guests")).toHaveLength(1);
  });

  it("shows an organiser who waits too, and lets them keep members out but not each other", async () => {
    here.server.signedIn = ana;
    const { clubId, eventId } = await full();
    await open(eventId);
    expect(guests()).toBe("Who is comingBo @bo_testKeep outWaiting for a seatCy @cy_testKeep out");
    await here.server.run(ana, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await here.server.run(bo, { kind: "set_role", clubId, memberId: member(bo), role: "organiser" });
    await comeBack();
    expect(guests()).toBe("Who is comingBo @bo_testWaiting for a seatCy @cy_testKeep out");
  });

  it("says that there is nobody yet, and afterwards who had a seat", async () => {
    here.server.signedIn = ana;
    const { eventId } = await here.tasting({}, bo);
    await open(eventId);
    expect(guests()).toBe("Who is comingNobody yet.");
    await come(bo, eventId);
    here.server.time.now += 34 * HOUR;
    await comeBack();
    expect(guests("Who had a seat")).toBe("Who had a seatBo @bo_testKeep out");
  });

  it("reads it again when somebody takes a seat on this page", async () => {
    const { eventId } = await here.tasting({}, bo, cy);
    await come(cy, eventId);
    await open(eventId);
    await press("I’m coming");
    expect(guests()).toBe("Who is comingCy @cy_testBo @bo_test");
    await press("I can’t come");
    expect(guests()).toBeNull();
  });

  it("shows more of them after a press", async () => {
    here.server.signedIn = ana;
    const { clubId, eventId } = await here.tasting({ seats: null });
    await crowd(here.server, clubId, 60);
    for (let n = 10; n < 70; n += 1) {
      here.server.time.now += 1000;
      await come(uuid(n), eventId);
    }
    await open(eventId);
    const rows = () => section("Who is coming")?.querySelectorAll("li").length ?? 0, before = rows();
    expect(before).toBeLessThan(60);
    await press("Show more people with a seat");
    expect([rows() > before, focused()?.startsWith(`G${10 + before}`)]).toEqual([true, true]);
  });
});

describe("keeping somebody out", () => {
  const QUESTION = "Keep \u2068Bo\u2069 out? They lose their seat and can’t come to this tasting. They stay in the club. We don’t tell them.";

  it("asks first, gives the seat to who waits, and lets them in again", async () => {
    here.server.signedIn = ana;
    const { eventId } = await full();
    await open(eventId);
    await pressOn(named("Keep out: Bo"));
    expect(focused()).toBe(QUESTION);
    await press("Cancel");
    expect(document.activeElement).toBe(named("Keep out: Bo"));
    await pressOn(named("Keep out: Bo"));
    await press("Keep out");
    expect(focused()).toBe("\u2068Bo\u2069 is kept out of this tasting.");
    expect(guests()).toBe("Who is coming\u2068Bo\u2069 is kept out of this tasting.Cy @cy_testKeep outKept outThey’re still in the club. We don’t tell them.Bo @bo_testLet in again");
    await pressOn(named("Let in again: Bo"));
    expect(guests()).toBe("Who is coming\u2068Bo\u2069 isn’t kept out any more.Cy @cy_testKeep out");
    expect(focused()).toBe("\u2068Bo\u2069 isn’t kept out any more.");
  });

  it("says beside the list why it didn't work", async () => {
    here.server.signedIn = ana;
    const { eventId } = await full();
    await open(eventId);
    here.server.next = [refusal("EVENTS_UNAVAILABLE")];
    await pressOn(named("Keep out: Bo"));
    await press("Keep out");
    expect([guests()?.includes("You can't do that for this tasting. Nothing was saved."), alertText()]).toEqual([true, "You can't do that for this tasting. Nothing was saved."]);
  });

  it("offers nothing about that person from the old list", async () => {
    here.server.signedIn = ana;
    const { eventId } = await full();
    await open(eventId);
    const answer = holdBack(isRead("guests"));
    await pressOn(named("Keep out: Bo"));
    await press("Keep out");
    expect([named("Keep out: Bo"), named("Keep out: Cy") !== null]).toEqual([null, true]);
    await answer();
    expect(named("Let in again: Bo")).not.toBeNull();
  });

  it("takes no press from a finger right after the list moved", async () => {
    here.server.signedIn = ana;
    const { eventId } = await full(), answer = holdBack(isRead("guests"));
    await open(eventId);
    const tapAfter = stopClock();
    await answer();
    await tapAfter(100, named("Keep out: Bo")!);
    expect(named("Keep out: Bo")?.textContent).toBe("Keep out");
    await tapAfter(400, named("Keep out: Bo")!);
    expect(button("Cancel")).toBeDefined();
  });

  it("offers no way to do it once the club is closed", async () => {
    here.server.signedIn = ana;
    const { clubId, eventId } = await full();
    await here.server.run(ana, { kind: "close_club", clubId });
    await open(eventId);
    expect([guests("Who had a seat"), button("Keep out")]).toEqual(["Who had a seatBo @bo_testWho waited for a seatCy @cy_test", undefined]);
  });
});
