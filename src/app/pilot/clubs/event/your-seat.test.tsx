import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import { alertText, ana, bo, button, buttons, comeBack, cy, focused, goTo, holdBack, isCommand, isRead, link, member, press, said, settle, signIn, stopClock } from "../clubs-test-helpers";
import { EventScreen } from "./event-screen";
import { eachTastingTest, HOUR } from "./event-test-helpers";

vi.mock("next/navigation", async () => (await import("../clubs-test-helpers")).navigation);
const here = eachTastingTest();

async function open(eventId: string) {
  goTo(`/pilot/clubs/event?id=${eventId}`);
  await mount(<main><EventScreen /></main>);
  await settle();
}
const seat = () => document.querySelector('section[aria-label="Your seat at this tasting"]')?.textContent ?? null;
const come = (who: string, eventId: string, coming = true) => here.server.plan(who, { kind: "answer_event", eventId, coming });
const standing = async (who: string, eventId: string) => {
  const answer = await here.server.clubs.tastingsAs(who).read({ view: "event", eventId });
  return answer.ok && answer.value.me?.seat;
};

describe("coming to a tasting", () => {
  it("takes a seat, says so, and shows the address", async () => {
    const { eventId } = await here.tasting({}, bo);
    await open(eventId);
    expect(seat()).toBe("I’m coming");
    await press("I’m coming");
    expect([said(), focused(), seat()]).toEqual(["You’re coming. You have a seat.", "You’re coming. You have a seat.", "You have a seatI can’t come"]);
    expect(document.body.textContent).toContain("12 Example Street");
    expect(await standing(bo, eventId)).toBe("going");
  });

  it("waits for a seat when all are taken", async () => {
    const { eventId } = await here.tasting({ seats: 1 }, bo, cy);
    await come(cy, eventId);
    await open(eventId);
    expect(seat()).toBe("All seats are taken. You can wait for one, in the order in which people said yes.Wait for a seat");
    await press("Wait for a seat");
    expect(said()).toBe("All seats are taken, so you wait for one. We’ll tell you when you get it.");
    expect(seat()).toBe("You’re waiting for a seatWe’ll tell you when you get one.Stop waiting");
    await press("Stop waiting");
    expect([said(), await standing(bo, eventId)]).toEqual(["You’re not coming.", "none"]);
  });

  it("says what the answer says when the last seat went in the meantime", async () => {
    const { eventId } = await here.tasting({ seats: 1 }, bo, cy);
    await open(eventId);
    await come(cy, eventId);
    await press("I’m coming");
    expect(said()).toBe("All seats are taken, so you wait for one. We’ll tell you when you get it.");
  });

  it("gives a seat up at once when nobody waits", async () => {
    const { eventId } = await here.tasting({}, bo);
    await come(bo, eventId);
    await open(eventId);
    await press("I can’t come");
    expect([said(), seat(), await standing(bo, eventId)]).toEqual(["You’re not coming.", "I’m coming", "none"]);
  });

  it("asks first when somebody waits for that seat", async () => {
    const { eventId } = await here.tasting({ seats: 1 }, bo, cy);
    await come(bo, eventId);
    await come(cy, eventId);
    await open(eventId);
    await press("I can’t come");
    const question = "Give up your seat? Somebody who waits gets it. If you change your mind, you wait behind everybody else.";
    expect([seat(), focused()]).toEqual([`You have a seat${question}Keep my seatGive it up`, question]);
    await press("Keep my seat");
    expect([focused(), await standing(bo, eventId)]).toEqual(["I can’t come", "going"]);
    await press("I can’t come");
    await press("Give it up");
    expect([said(), await standing(bo, eventId), await standing(cy, eventId)]).toEqual(["You’re not coming.", "none", "going"]);
  });

  it("offers a way off the list once it has started, and nothing after it", async () => {
    const { eventId } = await here.tasting({}, bo);
    await come(bo, eventId);
    here.server.time.now += 32 * HOUR;
    await open(eventId);
    await press("Take me off the list");
    expect(seat()).toContain("You can’t get your seat back, and you can’t read other people’s notes or write one any more.");
    await press("Take me off");
    expect([said(), seat(), await standing(bo, eventId)]).toEqual(["You’re off the list.", null, "none"]);
  });

  it("says to somebody who still waits then that they got none, and takes them off without a question", async () => {
    const { eventId } = await here.tasting({ seats: 1 }, bo, cy);
    await come(cy, eventId);
    await come(bo, eventId);
    here.server.time.now += 32 * HOUR;
    await open(eventId);
    expect(seat()).toBe("You didn’t get a seatTake me off the list");
    await press("Take me off the list");
    expect([said(), seat(), await standing(bo, eventId)]).toEqual(["You’re off the list.", null, "none"]);
  });

  it("says why it didn't work also when there is nothing about a seat to say it in", async () => {
    const { clubId, eventId } = await here.tasting({}, bo);
    await open(eventId);
    await here.put(clubId, bo);
    await press("I’m coming");
    expect([seat(), alertText()]).toEqual(["Only members of the club can come.Open the club", expect.stringContaining("club")]);
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it("shows nothing about seats once it is over or cancelled", async () => {
    const { eventId } = await here.tasting({}, bo);
    await come(bo, eventId);
    await here.server.plan(ana, { kind: "cancel_event", eventId });
    await open(eventId);
    expect(seat()).toBeNull();
  });

  it("says only that they can't come to somebody who is kept out", async () => {
    const { eventId } = await here.tasting({}, bo);
    await open(eventId);
    await here.server.plan(ana, { kind: "keep_out", eventId, memberId: member(bo), out: true });
    await press("I’m coming");
    expect(alertText()).toBe("You can't do that for this tasting. Nothing was saved.");
    await comeBack();
    expect(seat()).toBe("You can’t come to this tasting.");
  });
});

describe("somebody who isn't in the club", () => {
  it("is shown the way to the club, and a visitor the way to sign in", async () => {
    const { clubId, eventId } = await here.tasting();
    await open(eventId);
    expect(seat()).toBe("Only members of the club can come.Open the club");
    expect(link("Open the club")?.getAttribute("href")).toBe(`/pilot/clubs/club?id=${clubId}`);
    await signIn(here.server, null);
    expect(seat()).toBe("Sign in to come to this tasting.Sign in");
    expect(link("Sign in")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/clubs/event?id=${eventId}`)}`);
    here.server.time.now += 32 * HOUR;
    await comeBack();
    expect(seat()).toBeNull();
  });

  it("is shown the way to a profile when they have none", async () => {
    const { eventId } = await here.tasting();
    here.server.clubs.members.delete(member(bo));
    await open(eventId);
    expect(seat()).toBe("You need an active Terroir profile to come to this tasting.Set up or check your profile");
  });
});

describe("when something goes wrong", () => {
  it("looks again after an answer that got lost", async () => {
    const { eventId } = await here.tasting({}, bo);
    await open(eventId);
    here.server.next = ["saved but lost"];
    const answer = holdBack(isRead("event"));
    await press("I’m coming");
    expect(alertText()).toContain("we don’t know if this was saved");
    await answer();
    const looked = "We didn’t get a clear answer, so we looked again. This page shows how it is now.";
    expect([alertText(), seat(), said()]).toEqual([looked, `You have a seat${looked}I can’t come`, ""]);
  });

  it("offers nothing from an old read after the answer", async () => {
    const { eventId } = await here.tasting({}, bo);
    await open(eventId);
    const answer = holdBack(isRead("event"));
    await press("I’m coming");
    expect([said(), seat()]).toEqual(["You’re coming. You have a seat.", "You have a seat"]);
    await answer();
    expect(seat()).toBe("You have a seatI can’t come");
  });

  it("holds the buttons while it sends", async () => {
    const { eventId } = await here.tasting({}, bo);
    await open(eventId);
    const answer = holdBack(isCommand);
    await press("I’m coming");
    expect(button("Saving…").getAttribute("aria-busy") ?? String(button("Saving…").disabled)).toBe("true");
    await answer();
    expect(buttons()).not.toContain("Saving…");
  });

  it("takes the second half of a double tap for nothing", async () => {
    const { eventId } = await here.tasting({ seats: 1 }, bo, cy);
    await come(bo, eventId);
    await come(cy, eventId);
    await open(eventId);
    const tapAfter = stopClock();
    await tapAfter(1000, button("I can’t come"));
    await tapAfter(100, button("Give it up"));
    expect(await standing(bo, eventId)).toBe("going");
    await tapAfter(1000, button("Give it up"));
    expect(await standing(bo, eventId)).toBe("none");
  });
});
