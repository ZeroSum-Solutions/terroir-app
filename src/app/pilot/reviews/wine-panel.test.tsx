import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanup } from "@/test/render";

import {
  alertText, ana, bo, button, cy, guest, hasButton, member, mod, noteField, openPanel, page, press, pretendReviews, refused, rows, run, save, settle, text, v2019, v2020, type Server,
} from "./reviews-test-helpers";

let server: Server;
beforeEach(() => { server = pretendReviews(); });
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let show: Awaited<ReturnType<typeof openPanel>>["show"];
async function open(accountId: string | null = ana, editionId: string | null = v2019) {
  const opened = await openPanel(server, accountId, editionId);
  show = opened.show;
  return opened.container;
}

describe("what everybody reads", () => {
  it("shows the count and no average until five people have rated it, then the average", async () => {
    for (const person of [ana, bo, cy, mod]) await save(server, person, { halfStars: 9 });
    await open(null);
    expect(text()).toContain("Rated by 4 people. An average shows from 5.");
    await cleanup();
    server.members.push({ accountId: guest, memberId: member(guest), handle: "eli_test", displayName: "eli_test" });
    await save(server, guest, { halfStars: 6, editionId: v2020 });
    await open(null);
    // 2019 still has four. All vintages: 4 × 4.5 and 3 make 21 stars from five people.
    expect([...document.querySelectorAll("dl > div")].map((line) => line.textContent)).toEqual([
      "2019Rated by 4 people. An average shows from 5.", "All vintages4.2 of 5 stars, from 5 people. Each person counts once, with what they said last.",
    ]);
  });

  it("names the vintage of each review on the page of the whole wine, and shows words as text only", async () => {
    await save(server, bo, { note: "<b>Loud</b>\nand young" });
    await save(server, cy, { editionId: null, halfStars: 3 });
    const container = await open(null, null);
    expect(rows()[0]).toMatch(/cy_test.*1\.5 of 5 stars · vintage not given/);
    expect(rows()[1]).toMatch(/bo_test.*4 of 5 stars · 2019<b>Loud<\/b>/);
    expect(container.querySelector("b")).toBeNull();
    await show(v2019);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).not.toContain("·");
  });

  it("says why a review is not counted, and links to its writer only while there is one to open", async () => {
    server.options.onWineTeam = (memberId) => memberId === member(bo);
    await save(server, bo);
    await save(server, cy);
    server.members[2].closed = true;
    await open(null);
    expect(rows()[0]).toMatch(/^Former member/);
    expect(rows()[0]).toMatch(/Not counted in the average\.$/);
    expect(rows()[1]).toContain("Has worked with this wine’s producer. Not counted in the average.");
    expect([...document.querySelectorAll('li a[href^="/pilot/people"]')].map((link) => link.getAttribute("href"))).toEqual([`/pilot/people?id=${member(bo)}`]);
  });

  it("lets a member report somebody else's review, and nobody their own", async () => {
    await save(server, ana);
    await save(server, bo);
    await open(ana, null);
    expect(rows().map((row) => row.includes("Report"))).toEqual([true, false]);
    expect(rows()[1]).toContain("Your review. Who can see it: everyone");
  });

  it("shows one's own review of the vintage once, above the others, and says when it doesn't count", async () => {
    await save(server, ana, { audience: "followers", note: "Mine." });
    await open();
    expect([text().split("Mine.").length - 1, rows()]).toEqual([1, []]);
    expect(text()).toMatch(/Who can see it: my followers\. Saved .*Not counted in the average\.Edit.*No other reviews to show\./);
    await save(server, bo);
    await cleanup();
    await open();
    expect(rows().map((row) => /^bo_test/.test(row))).toEqual([true]);
  });

  async function writeMany(count = 23) {
    for (let n = 0; n < count; n += 1) {
      const accountId = `00000000-0000-4000-8000-0000000005${String(n).padStart(2, "0")}`;
      server.members.push({ accountId, memberId: accountId.replace("0005", "0006"), handle: `h_${n}`, displayName: `Person ${n}` });
      await save(server, accountId);
    }
  }
  it("goes on at the first earlier review after they were asked for", async () => {
    await writeMany();
    await open(null);
    expect(rows()).toHaveLength(20);
    await press(button("Show earlier reviews"));
    expect(rows()).toHaveLength(23);
    expect(document.activeElement?.textContent).toMatch(/^Person 2@/);
    expect(hasButton("Show earlier")).toBe(false);
  });

  it("goes to the last review when only the reader's own was left to bring", async () => {
    await save(server, ana);
    await writeMany(20);
    await open();
    await press(button("Show earlier reviews"));
    expect([rows().length, document.activeElement?.textContent?.startsWith("Person 0")]).toEqual([20, true]);
  });

  it("leaves the focus where the person went while the earlier reviews were on their way", async () => {
    await writeMany();
    await open();
    let answer!: (value: undefined) => void;
    server.nextRead = [new Promise<undefined>((done) => { answer = done; })];
    await press(button("Show earlier reviews"));
    await press(button("Write a review"));
    noteField().focus();
    answer(undefined);
    await settle();
    expect([rows().length, document.activeElement === noteField()]).toEqual([23, true]);
  });

  it.each([["empty lines", `a${"\n \n".repeat(600)}b`, "a\n\nb", false], ["a letter on each line", "a\n".repeat(900), `${"a\n".repeat(9)}a …`, true], ["one long line", "word ".repeat(390), `${"word ".repeat(99)}word …`, true]])("keeps a note of %s from filling the page", async (_, note, start, hasMore) => {
    await save(server, bo, { note: note.trim() });
    await open(null);
    const shown = () => document.querySelector("li p.whitespace-pre-line")!.textContent!;
    expect([shown(), hasButton("Show all of it")]).toEqual([start, hasMore]);
    if (!hasMore) return;
    await press(button("Show all of it"));
    expect(shown()).toBe(note.trim());
    await press(button("Show less"));
    expect(shown()).toBe(start);
  });

  it("shows what other sources said apart, on their own scale, with the licence", async () => {
    await run(server, mod, { kind: "add_statement", wineId: page, editionId: v2019, source: "invented", link: null, confidence: "medium", rating: { value: "92", ratings: 1 }, saidOn: "1961-05", words: "Still young." });
    await open(null);
    const [reviews, others] = document.querySelectorAll("section");
    expect(others.textContent).toMatch(/From other sources.*92 on a scale from 0 to 100, from 1 rating“Still young.”May 1961. From its source, not checked.Licence: Written for this test build/);
    expect(reviews.textContent).not.toContain("92");
  });
});

describe("when there is nothing to show", () => {
  it.each([["age_needed", 403], ["not_ready", 503], ["PEOPLE_AGE_NEEDED", 403], ["WINES_NOT_FOUND", 404]])("shows nothing after %s", async (code, status) => {
    server.nextRead = [refused(code, status)];
    expect((await open(null)).textContent).toBe("");
  });

  it("offers to try again after a fault, and reads it then", async () => {
    await save(server, bo);
    server.nextRead = [new Response("<html>", { status: 502 })];
    await open();
    expect(alertText()).toBe("We couldn’t load this. Check the connection, then try again.");
    button("Try again").focus();
    await press(button("Try again"));
    expect([alertText(), rows().length, document.activeElement?.textContent]).toEqual([null, 1, "Reviews"]);
  });

  it("brings the other sources too when a first read that failed is tried again", async () => {
    await run(server, mod, { kind: "add_statement", wineId: page, editionId: v2019, source: "invented", link: null, confidence: "low", rating: null, saidOn: null, words: "Closed at first." });
    server.nextRead = [new Response("<html>", { status: 502 }), new Response("<html>", { status: 502 })];
    await open(null);
    await press(button("Try again"));
    await press(button("Try again"));
    expect([hasButton("Try again"), text().includes("Closed at first.")]).toEqual([false, true]);
  });

  it("takes a fault for a fault, also when it carries a code", async () => {
    server.nextRead = [refused("SETUP_UNAVAILABLE", 503)];
    await open();
    expect(hasButton("Try again")).toBe(true);
  });

  it("asks once who is signed in when a member is answered as a visitor, and never for somebody who hasn't joined", async () => {
    const rechecks = vi.fn();
    window.addEventListener("terroir:session-changed", rechecks);
    await open(guest);
    await show(v2020);
    expect(rechecks).not.toHaveBeenCalled();
    await cleanup();
    await open(ana);
    server.signedIn = null;
    await show(v2020);
    await show(v2019);
    expect(rechecks).toHaveBeenCalledTimes(1);
    window.removeEventListener("terroir:session-changed", rechecks);
  });

  it("shows nothing that was read for somebody else", async () => {
    await save(server, bo, { audience: "members" });
    await open(ana);
    server.signedIn = cy;
    await show(v2020);
    await show(v2019);
    expect(text()).not.toContain("bo_test");
  });
});

describe("the way in", () => {
  it("sends a visitor to sign in and back here, and somebody who hasn't joined to join", async () => {
    await open(null);
    const link = document.querySelector<HTMLAnchorElement>('a[href="/login"]')!;
    link.addEventListener("click", (event) => event.preventDefault());
    await press(link);
    expect(link.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    await cleanup();
    await open(guest);
    expect(document.querySelector('a[href="/pilot/people/join"]')?.textContent).toBe("Join to write a review");
    expect(hasButton("Write a review")).toBe(false);
  });
});
