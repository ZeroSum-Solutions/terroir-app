import { describe, expect, it } from "vitest";

import { catalogEntry, identity, lot } from "@/domains/agents/tools/fixtures.test-helper";
import { guidedConversation } from "./demo-conversation.test-helper";
import { parseRequest } from "./parse-request";
import type { RedirectJob } from "./redirect";

const JOBS: [message: string, job: RedirectJob][] = [
  ["Open a bottle of Nebbiolo", "open_or_pour"], ["Please pour 2 glasses of Barolo d’Alba, thanks!", "open_or_pour"], ["Pour 150 ml of Nebbiolo", "open_or_pour"],
  ["Close this bottle", "close_bottle"], ["Can you write off the Barolo?", "write_off"],
  ["Undo the last pour", "undo_pour"], ["Undo the last delivery", "undo_delivery"],
  ["Order 6 more bottles of Nebbiolo", "order"], ["Order more wine", "order"], ["Place an order", "order"],
  ["Give Sam access", "team"], ["Invite Sam", "team"], ["Add someone new to the team", "team"], ["Remove Sam from the team", "team"],
  ["Change the time zone", "venue_settings"], ["Add a new venue", "venue"],
  ["Reset my password", "password"], ["I forgot my password", "password"], ["Sign me out", "sign_out"], ["How do I sign out?", "sign_out"],
];

async function said(message: string) {
  const chat = guidedConversation({});
  return { chat, ...(await chat.say(message)) };
}

describe("a job that only a screen can do", () => {
  it.each(JOBS)("%j names its screen", (message, job) => {
    expect(parseRequest(message)).toEqual({ kind: "redirect", job });
  });

  const SCREENS: Record<RedirectJob, string> = {
    open_or_pour: "Service screen", close_bottle: "Service screen", write_off: "Service screen", undo_pour: "Service screen", undo_delivery: "Receive screen",
    order: "Purchasing screen", team: "Team screen", venue: "Set up screen", venue_settings: "Venue settings", password: "change your password on your account page", sign_out: "sign out on your account page",
  };
  it.each(JOBS)("%j reads nothing and names the right screen", async (message, job) => {
    const { chat, reads, text } = await said(message);
    expect(reads).toEqual([]);
    expect(text).toContain(SCREENS[job]);
    expect(text).toContain("Nothing was changed.");
    expect([chat.receives, chat.counts]).toEqual([[], []]);
  });

  it("reads a long message of spaces quickly", () => {
    const start = performance.now();
    for (const lead of ["please sign out", "undo the last", "open a bottle of a"]) expect(parseRequest(lead + " ".repeat(3_980) + "x?!x").kind).not.toBe("redirect");
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("what keeps its answer", () => {
  it.each([
    ["Open the Today screen", "help"], ["Close this chat", "help"], ["Shift handover", "help"], ["Who can see this?", "help"], ["Undo", "help"],
    ["Order them by price", "help"], ["Order some of these by price", "help"], ["Order 10 wines by price", "help"], ["Order more recent ones first", "help"],
    ["Open the bottle list", "help"], ["Open a bottle shop", "help"], ["Close the bottle shop", "help"], ["Close this bottle view", "help"], ["Pour me a glass of water", "help"], ["Pour 150 ml or 175 ml?", "help"],
    ["Write off a bad invoice", "help"], ["Write off the bill", "help"], ["Write off this receipt", "help"], ["Write off the Beta invoice", "help"], ["Write off 2 glasses", "help"],
    ["Invite guests to a tasting", "help"], ["Invite a guest", "help"], ["Invite our customers", "help"], ["Invite Sam over", "help"], ["Give a guest access", "help"], ["Remove myself from the team", "help"],
    ["Add a venue to the restaurant", "help"], ["Add a room to the restaurant", "help"], ["Remove a wine from the restaurant", "help"], ["Change the music", "help"],
    ["Add 6 bottles for the team", "stock"], ["Can you open a new bottle?", "stock"], ["Don’t open a bottle", "stock"], ["Which bottles are open?", "stock"], ["Receive 6 bottles of Nebbiolo", "receive"], ["I counted 4 bottles of Open a Bottle", "count"],
  ])("%j is still %s", (message, kind) => {
    expect(parseRequest(message).kind).toBe(kind);
  });
});

describe("in the middle of a request", () => {
  const nebbiolo = identity(1, { producerName: "Alpha", wineName: "Nebbiolo" });
  const other = identity(2, { producerName: "Beta", wineName: "Nebbiolo" });

  const none = identity(3, { producerName: "Clos", wineName: "Rouge", vintageYear: 2020 });
  const data = { stock: { lots: [lot(1, 1, 4, nebbiolo), lot(2, 2, 4, other), lot(3, 3, 4, none)], bottles: [] }, catalog: [catalogEntry(1, nebbiolo), catalogEntry(2, other), catalogEntry(3, none)] };

  // Which wine; a wine that isn't here, so other words; and a wine shown for a yes.
  it.each([[["Receive 6 bottles of Nebbiolo"]], [["Receive 6 bottles of Chablis 2015"]], [["Receive 6 bottles of Nebbiolo", "not Beta"]], [["I counted 4 bottles of Nebbiolo"]]])(
    "after %j a job for a screen is answered as one, never as a wine's name", async (before) => {
      for (const [message, screen] of [["Close this bottle", "Service screen"], ["Sign me out", "account page"], ["Undo the last pour", "Service screen"]] as const) {
        const chat = guidedConversation(data);
        for (const earlier of before) await chat.say(earlier);
        const { text, reads } = await chat.say(message);
        expect(text).toContain(screen);
        expect(text).not.toContain("lookup");
        expect(reads).toEqual([]);
        // The request before it is over: a short answer to it prepares nothing.
        await chat.say("Beta");
        expect([chat.receives, chat.counts]).toEqual([[], []]);
      }
    });

  it("a listed wine that goes by such words can still be picked", async () => {
    const [a, b] = [identity(1, { producerName: "Alpha", wineName: "Sign Out" }), identity(2, { producerName: "Alpha", wineName: "Sign In" })];
    const chat = guidedConversation({ stock: { lots: [lot(1, 1, 4, a), lot(2, 2, 4, b)], bottles: [] }, catalog: [catalogEntry(1, a), catalogEntry(2, b)] });
    expect((await chat.say("Receive 6 bottles of Alpha")).text).toContain("Sign In");
    await chat.say("Sign Out");
    expect(chat.receives).toHaveLength(1);
  });
});
