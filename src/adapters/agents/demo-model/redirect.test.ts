import { describe, expect, it } from "vitest";

import { catalogEntry, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "./demo-conversation.test-helper";
import { parseRequest } from "./parse-request";
import type { RedirectJob } from "./redirect";

const JOBS: [message: string, job: RedirectJob][] = [
  ["Open a bottle of Nebbiolo", "open_or_pour"], ["Pour 2 glasses", "open_or_pour"], ["Pour 150 ml of Nebbiolo", "open_or_pour"],
  ["Close this bottle", "close_bottle"], ["Can you write off the Barolo?", "write_off"],
  ["Undo the last pour", "undo_pour"], ["Undo the last delivery", "undo_delivery"],
  ["Order more Nebbiolo", "order"], ["Place an order", "order"],
  ["Give Sam access", "team"], ["Invite Sam", "team"], ["Add someone to the team", "team"], ["Remove Sam from the team", "team"],
  ["Change the time zone", "venue_settings"], ["Add a new venue", "venue"],
  ["Reset my password", "password"], ["I forgot my password", "password"], ["Sign me out", "sign_out"], ["How do I sign out?", "sign_out"],
];

describe("a job that only a screen can do", () => {
  it.each(JOBS)("%j names its screen", (message, job) => {
    expect(parseRequest(message)).toEqual({ kind: "redirect", job });
  });

  it.each([...new Map(JOBS.map(([message, job]) => [job, message])).values()])("%j reads nothing and says that nothing was changed", async (message) => {
    const { reads, text } = await guidedConversation({}).say(message);
    expect(reads).toEqual([]);
    expect(text).toMatch(/(?:screen|page|settings)\b.*Nothing was changed\.\n/);
  });
});

describe("what keeps its answer", () => {
  it.each([
    ["Open the Today screen", "help"], ["Close this chat", "help"], ["Shift handover", "help"], ["Who can see this?", "help"], ["Undo", "help"],
    ["Order them by price", "help"], ["Invite guests to a tasting", "help"], ["Change the music", "help"],
    ["Add 6 bottles for the team", "stock"], ["Can you open a new bottle?", "stock"], ["Don’t open a bottle", "stock"], ["Which bottles are open?", "stock"], ["Receive 6 bottles of Nebbiolo", "receive"], ["I counted 4 bottles of Open a Bottle", "count"],
  ])("%j is still %s", (message, kind) => {
    expect(parseRequest(message).kind).toBe(kind);
  });
});

describe("in the middle of a request", () => {
  const nebbiolo = identity(1, { producerName: "Alpha", wineName: "Nebbiolo" });
  const other = identity(2, { producerName: "Beta", wineName: "Nebbiolo" });

  it("a job for a screen is answered as one, and prepares nothing", async () => {
    const chat = guidedConversation({ stock: { lots: [lot(1, 1, 4, nebbiolo), lot(2, 2, 4, other)], bottles: [] }, catalog: [catalogEntry(1, nebbiolo), catalogEntry(2, other)] });
    const asked = await chat.say("Receive 6 bottles of Nebbiolo");
    expect(asked.text).toContain("Beta");
    const { text } = await chat.say("Undo the last pour");
    expect(text).toContain("Service screen");
    expect((await chat.say("Receive 6 bottles of Beta Nebbiolo")).text).not.toContain("Service screen");
  });
});
