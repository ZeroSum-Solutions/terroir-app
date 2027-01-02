import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { finishCommands, type Claim, type OwnBottle } from "@/domains/pilot/bottles/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { READ_LIMIT_MS } from "@/lib/pilot/read-fetch";
import { cleanup, mount } from "@/test/render";

import { BottleHistory } from "./bottle-history";
import {
  actorOf, alerts, ana, bo, button, CELLAR, comeBack, drink, fails, GIFT, HOME, isKept, later, leave, lines, press, pretendBottles, RACK, settle, status, text, TINTO, uuid,
} from "./bottles-test-helpers";
import BottlesPage, { generateMetadata } from "./page";

let server: ReturnType<typeof pretendBottles>;
let bottle: string;

beforeEach(() => {
  server = pretendBottles();
  [bottle] = server.bottles.add(actorOf(ana), TINTO);
});
afterEach(leave);

async function open(bottleId: string | null = bottle) {
  const page = await mount(<BottleHistory bottleId={bottleId} />);
  await settle();
  return page;
}
const titles = () => lines().map((line) => line.querySelector("h3")?.textContent);
const headings = () => [...document.querySelectorAll("h1")].map((one) => one.textContent);
async function look(): Promise<OwnBottle> {
  const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.value.bottle;
}
const tell = (claim: Partial<Claim> = {}) => server.run(ana, { kind: "add_claim", bottleId: bottle, claim: { ...GIFT, ...claim } });

describe("one bottle's history", () => {
  it("shows added, moved, placed, opened and finished in order, each with its source", async () => {
    server.bottles.move(bottle, CELLAR);
    server.bottles.put(bottle, RACK);
    for (const command of finishCommands(await look(), { kind: "waste", reason: "corked" })) await server.run(ana, command);
    await tell();
    const page = await open();
    expect(headings()).toEqual(["Tinto"]);
    expect(page.querySelector("header")?.textContent).toBe("TintoCasa Verde, 2016Finished, 750 mlHome, BasementOnly you can see this." + `Bottle ID ${bottle}`);
    expect(document.getElementById(page.querySelector("section")?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Where it has been");
    expect(text()).toContain("The oldest line comes first, after any line without a date.");
    expect(titles()).toEqual(["Received as a gift", "Added to your collection", "Moved to Home, Basement", "Put in Hall rack", "Opened", "Left Hall rack", "Threw away 750 ml", "Finished"]);
    expect(lines().map((line) => line.querySelector("[data-source]")?.textContent)).toEqual([
      "What you said", "Recorded when it was added", "Recorded by Terroir", "From your storage map", "Recorded by Terroir", "From your storage map", "Recorded by Terroir", "Recorded by Terroir",
    ]);
    expect(lines()[6].textContent).toContain("Reason: Corked");
    expect(page.querySelector('a[href="/pilot/collection"]')?.textContent).toBe("Back to your collection");
  });

  it("says where the bottle is now, and nothing about a place when it is gone", async () => {
    server.bottles.put(bottle, RACK);
    const page = await open();
    const others = () => [...page.querySelectorAll("a")].filter((link) => link.textContent === "All bottles that left");
    expect(page.querySelector("header")?.textContent).toContain("Sealed, 750 mlHome: Hall rack, Row 2, column 4");
    expect(others()).toEqual([]);
    server.bottles.retire(bottle);
    await comeBack();
    expect(page.querySelector("header")?.textContent).toContain("Sealed, 750 ml. No longer in your collection.Only");
    expect(others().map((link) => link.getAttribute("href"))).toEqual(["/pilot/bottles"]);
    const guard = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", guard);
    expect(await isKept(others()[0])).toBe(true);
    window.removeEventListener("terroir:workspace-navigation", guard);
  });

  it("is what the page shows for the bottle in its address", async () => {
    await mount(await BottlesPage({ searchParams: Promise.resolve({ id: bottle }) }));
    await settle();
    expect(headings()).toEqual(["Tinto"]);
    await cleanup();
    await mount(await BottlesPage({ searchParams: Promise.resolve({ id: [bottle, bottle] }) }));
    expect(text()).toContain("This address doesn’t name a bottle.");
    for (const id of [bottle, "", [bottle, bottle]]) expect((await generateMetadata({ searchParams: Promise.resolve({ id }) })).title).toBe("Bottle history");
    await cleanup();
    await mount(await BottlesPage({ searchParams: Promise.resolve({ id: "" }) }));
    expect(text()).toContain("This address doesn’t name a bottle.");
  });
});

describe("a long history", () => {
  beforeEach(() => drink(server, bottle, 101));

  it("reads further when asked, goes on at the first new line, and keeps all of it on a return to the tab", async () => {
    await open();
    expect(lines()).toHaveLength(100);
    await server.run(ana, { kind: "pour", bottleId: bottle, expectedVersion: 101, remainingMl: 650, amountMl: 50 });
    await press("Show later lines");
    expect(lines()).toHaveLength(103);
    // The bottle is shown as the newest page has it, like the lines below.
    expect(text()).toContain("Open, 600 of 750 ml left");
    expect(document.activeElement).toBe(lines()[100]);
    expect(lines()[100].getAttribute("tabindex")).toBe("-1");
    expect(button("Show later lines")).toBeUndefined();
    await tell();
    await act(async () => lines()[100].blur());
    const read = later();
    server.next = [read.wait];
    await comeBack();
    await read.go();
    expect([lines().length, document.activeElement]).toEqual([104, document.body]);
  });

  it("goes on at the last line when the later ones are gone, because they were changed on another device", async () => {
    const [short] = server.bottles.add(actorOf(ana), TINTO);
    await drink(server, short, 99);
    const { entryId } = await server.run(ana, { kind: "add_claim", bottleId: short, claim: { ...GIFT, when: new Date(server.clock.time + 86_400_000).toISOString().slice(0, 10) } });
    await open(short);
    await server.run(ana, { kind: "correct_claim", bottleId: short, entryId, claim: GIFT });
    await press("Show later lines");
    expect([lines().length, document.activeElement, button("Show later lines")]).toEqual([100, lines()[99], undefined]);
  });

  it("shows a claim once when it was changed on another device between two pages, and still goes on at the first new line", async () => {
    const { entryId } = await tell({ when: null });
    await open();
    const before = lines();
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: new Date(server.clock.time).toISOString().slice(0, 10), kind: "bought" } });
    await press("Show later lines");
    expect(titles().filter((title) => title === "Received as a gift" || title === "Bought")).toEqual(["Bought"]);
    expect(document.activeElement).toBe(lines().find((line) => !before.includes(line)));
  });

  it("shows a pour as undone when the undo came between two pages", async () => {
    await open();
    const first = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
    const last = await look();
    if (!first.ok || first.value.next === null) throw new Error("There is no second page.");
    const rest = await server.bottles.as(ana).read({ view: "bottle", id: bottle, after: first.value.next });
    const pour = first.value.rows.find((row) => row.kind === "pour");
    if (!rest.ok || !pour) throw new Error("There is no pour.");
    const undo = { kind: "undo", entryId: uuid(900), at: "2025-12-01T12:00:00.000000Z", version: last.state.version + 1, amountMl: pour.amountMl, remainingMl: 750, undoes: pour.entryId };
    server.next = [Response.json({ version: 1, accountId: ana, view: "bottle", body: { ...rest.value, rows: [...rest.value.rows, undo], next: null } })];
    const line = () => lines().find((one) => one.dataset.entry === pour.entryId)!;
    expect([line().dataset.over, line().textContent?.includes("ml were left")]).toEqual([undefined, true]);
    await press("Show later lines");
    expect(titles()).toContain(`Put back ${pour.amountMl} ml`);
    expect([line().dataset.over, line().textContent?.includes("This was undone later."), line().textContent?.includes("were left")]).toEqual(["true", true, false]);
  });

  it("reads from the start when the place to go on from is no good any more", async () => {
    await open();
    server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
    await press("Show later lines");
    expect([lines().length, alerts().length, button("Show later lines"), document.activeElement]).toEqual([100, 1, undefined, button("Try again")]);
    server.reads = [];
    await press("Try again");
    expect([server.reads.map((url) => url.includes("after=")), lines().length, alerts()]).toEqual([[false], 100, []]);
    await press("Show later lines");
    expect(lines()).toHaveLength(102);
  });

  it("goes to the heading when the bottle is gone by the time of the next page", async () => {
    await open();
    server.next = [fails("BOTTLES_NOT_FOUND", 404)];
    await act(async () => button("Show later lines")!.focus());
    await press("Show later lines");
    expect([lines(), alerts(), document.activeElement]).toEqual([[], ["We can't find this bottle in your collection."], document.querySelector("h1")]);
  });

  it("never puts another bottle's page under this one", async () => {
    const [second] = server.bottles.add(actorOf(ana), { ...TINTO, wine: { ...TINTO.wine, wineName: "Blanco" } });
    const answer = await server.bottles.as(ana).read({ view: "bottle", id: second });
    await open();
    server.next = [Response.json({ version: 1, accountId: ana, view: "bottle", body: answer.ok && answer.value })];
    await press("Show later lines");
    expect([headings(), lines().length, alerts().length]).toEqual([["Tinto"], 100, 1]);
  });

  it("keeps the lines that are there when the next ones don't come, and goes on at them after another try", async () => {
    await open();
    server.next = ["lost"];
    await press("Show later lines");
    expect(lines()).toHaveLength(100);
    expect(alerts()).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    expect(button("Show later lines")).toBeUndefined();
    expect(document.activeElement).toBe(button("Try again"));
    await press("Try again");
    expect(lines()).toHaveLength(102);
    expect(document.activeElement).toBe(lines()[100]);
  });

  it("stays usable when a return to the tab can't load it again", async () => {
    await open();
    const read = later();
    server.next = [read.wait.then(() => Response.json(null))];
    await comeBack();
    expect([lines().length, button("Show later lines")?.disabled]).toEqual([100, true]);
    await read.go();
    expect([lines().length, button("Show later lines")?.disabled, alerts().length]).toEqual([100, false, 1]);
    // The next return reads again by itself, and takes the button away.
    await act(async () => button("Try again")!.focus());
    server.next = ["lost"];
    await comeBack();
    expect([alerts().length, document.activeElement]).toEqual([1, lines()[99]]);
    await press("Try again");
    expect([alerts(), document.activeElement]).toEqual([[], lines()[99]]);
  });

  it("stops an older read for a newer one and when the page goes, and says nothing of it", async () => {
    await open();
    const body = later();
    const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
    if (!answer.ok) throw new Error(answer.refusal);
    // A whole answer that comes too late, with a line that isn't true any more.
    const late = { version: 1, accountId: ana, view: "bottle", body: { ...answer.value, bottle: { ...answer.value.bottle, wine: { ...TINTO.wine, wineName: "Late" } }, next: null } };
    server.next = [Object.assign(new Response(), { json: () => body.wait.then(() => late) })];
    await press("Show later lines");
    const stopped = () => vi.mocked(fetch).mock.calls.at(-1)?.[1]?.signal?.aborted;
    const older = vi.mocked(fetch).mock.calls.at(-1)?.[1]?.signal;
    await comeBack();
    await body.go();
    expect([older?.aborted, alerts(), lines().length, headings()]).toEqual([true, [], 100, ["Tinto"]]);
    server.next = [later().wait];
    await press("Show later lines");
    expect(stopped()).toBe(false);
    await cleanup();
    expect(stopped()).toBe(true);
  });
});

describe("whose page it is", () => {
  it("says what it is doing while it asks who is here and while it reads", async () => {
    const [account, read] = [later(), later()];
    server.nextAccount = [account.wait];
    server.next = [read.wait];
    await mount(<BottleHistory bottleId={bottle} />);
    expect([headings(), status()]).toEqual([["Bottle history"], "Checking who is signed in…"]);
    await account.go();
    expect([headings(), status()]).toEqual([["Bottle history"], "Loading…"]);
    await read.go();
    expect(headings()).toEqual(["Tinto"]);
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.cache)).toEqual(["no-store", "no-store"]);
  });

  it("hides at once on a return to the tab, until the same person is confirmed", async () => {
    await open();
    const account = later();
    server.nextAccount = [account.wait];
    await act(async () => { requestPilotVisibilityCheck(); expect(lines()[0].closest("[hidden]")).not.toBeNull(); });
    await settle();
    expect(lines()[0].closest("[hidden]")).not.toBeNull();
    expect(status()).toContain("Checking your account…");
    await account.go();
    expect(lines()[0].closest("[hidden]")).toBeNull();
  });

  it("starts over for the next person on the same device", async () => {
    await open();
    server.signedIn = bo;
    const read = later();
    server.next = [read.wait];
    await comeBack();
    // Their own answer isn't there yet, and nothing of the last person is either.
    expect([headings(), lines(), status()]).toEqual([["Bottle history"], [], "Loading…"]);
    await read.go();
    expect(text()).not.toContain("Tinto");
    expect(text()).toContain("We can't find this bottle in your collection.");
  });

  it("asks who is here when the server says that the account changed, and shows the last person's bottle to nobody", async () => {
    await drink(server, bottle, 101);
    await open();
    server.next = [fails("ACCOUNT_CHANGED", 409)];
    const account = later();
    server.nextAccount = [account.wait];
    server.signedIn = bo;
    await press("Show later lines");
    expect(lines()[0].closest("[hidden]")).not.toBeNull();
    await account.go();
    expect([lines(), text().includes("Tinto")]).toEqual([[], false]);
  });

  it("forgets who it was after a signed-out answer", async () => {
    await open();
    server.signedIn = null;
    await comeBack();
    expect(text()).toContain("You’re signed out");
    server.signedIn = ana;
    server.nextAccount = [later().wait];
    const { length } = server.reads;
    await comeBack();
    expect([headings(), status(), server.reads.length]).toEqual([["Bottle history"], "Checking who is signed in…", length]);
  });

  it("keeps all pages, and speaks of nothing typed, when it can't be told who came back", async () => {
    await drink(server, bottle, 101);
    await open();
    await press("Show later lines");
    server.nextAccount = [new Response(null, { status: 500 })];
    await comeBack();
    expect([alerts(), button("Clear"), lines()[0].closest("[hidden]") !== null]).toEqual([["We can’t show which account is signed in right now."], undefined, true]);
    await press("Try again");
    expect([alerts(), lines().length, lines()[0].closest("[hidden]")]).toEqual([[], 102, null]);
  });

  it("says when it can't be told who is here, and tries again", async () => {
    server.nextAccount = [new Response(null, { status: 500 }), "lost"];
    await open();
    expect([headings(), alerts()]).toEqual([["Bottle history"], ["We can’t show which account is signed in right now."]]);
    await act(async () => button("Try again")!.focus());
    await press("Try again");
    // Again it can't be told, and the button is a new one.
    expect([headings(), document.activeElement]).toEqual([["Bottle history"], button("Try again")]);
    await press("Try again");
    expect([headings(), document.activeElement]).toEqual([["Tinto"], document.querySelector("h1")]);
  });

  it("holds nobody for an undo whose answer never came, once the page can't be shown", async () => {
    await drink(server, bottle, 2);
    await open();
    const stays = () => { const event = new Event("terroir:workspace-navigation", { cancelable: true }); act(() => { window.dispatchEvent(event); }); return event.defaultPrevented; };
    await press("Undo: ");
    server.nextSent = ["lost"];
    await press("Yes, undo it");
    expect([button("Send again") !== undefined, stays()]).toEqual([true, true]);
    server.nextAccount = [new Response(null, { status: 500 })];
    await comeBack();
    expect([alerts(), stays()]).toEqual([["We can’t show which account is signed in right now."], false]);
    await press("Try again");
    expect([button("Send again") !== undefined, stays()]).toEqual([true, true]);
  });

  it("goes back to the collection in the address only when the bottle is there", async () => {
    const way = () => [...document.querySelectorAll("a")].map((one) => [one.textContent, one.getAttribute("href")]);
    const tenantId = uuid(900);
    await mount(<BottleHistory bottleId={bottle} tenantId={tenantId} />);
    await settle();
    expect(way()).toContainEqual(["Back to your collection", `/pilot/collection?tenantId=${tenantId}`]);
    server.bottles.retire(bottle);
    await comeBack();
    expect(way()).toContainEqual(["All bottles that left", `/pilot/bottles?tenantId=${tenantId}`]);
    await cleanup();
    await mount(<BottleHistory bottleId={uuid(901)} tenantId={tenantId} />);
    await settle();
    expect(way()).toEqual([["Go to your collection", "/pilot/collection"]]);
  });

  it("doesn't ask for ever when only a later page is refused", async () => {
    await drink(server, bottle, 101);
    await open();
    await press("Show later lines");
    server.reads = [];
    server.next = Array.from({ length: 20 }, (_, index) => (index % 2 === 0 ? null : fails("SETUP_AUTH_REQUIRED", 401)));
    await comeBack();
    await settle();
    expect([alerts(), server.reads.length]).toEqual([["Sign in again to continue."], 4]);
  });

  it("doesn't show the words of a refusal that the account check has answered", async () => {
    await open();
    const [seen, read] = [vi.fn(), later()];
    const watch = new MutationObserver(() => { for (const one of document.querySelectorAll('[role="alert"]')) if (!one.closest("[hidden]")) seen(one.textContent); });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });
    server.next = [fails("SETUP_AUTH_REQUIRED", 401), read.wait];
    await comeBack();
    await read.go();
    watch.disconnect();
    expect([seen.mock.calls, headings()]).toEqual([[], ["Tinto"]]);
  });

  it.each([["a code", { code: "SETUP_AUTH_REQUIRED" }], ["words only", { message: "Sign in again." }]])("asks who is here when a read is answered 401 with %s, each time and not for ever", async (_, body) => {
    const unknown = () => Response.json(body, { status: 401 });
    await open();
    for (const time of [1, 2]) {
      server.next = [unknown()];
      await comeBack();
      expect([headings(), alerts()], String(time)).toEqual([["Tinto"], []]);
    }
    server.next = [unknown(), unknown(), unknown()];
    await comeBack();
    expect([headings(), alerts(), server.next.length]).toEqual([["Bottle history"], ["Sign in again to continue."], 1]);
    // By now they are signed out for the account check too, and a press finds that out.
    server.signedIn = null;
    await press("Try again");
    expect([text().includes("You’re signed out"), alerts()]).toEqual([true, []]);
  });

  it("goes on at the sign-in link when another try finds nobody signed in", async () => {
    server.nextAccount = [new Response(null, { status: 500 })];
    server.signedIn = null;
    await open();
    await act(async () => button("Try again")!.focus());
    await press("Try again");
    expect(document.activeElement?.textContent).toBe("Sign in");
  });

  it("goes on at the sign-in link also when the page was shown before", async () => {
    await open();
    server.nextAccount = [new Response(null, { status: 500 })];
    await comeBack();
    server.signedIn = null;
    await act(async () => button("Try again")!.focus());
    await press("Try again");
    expect(document.activeElement?.textContent).toBe("Sign in");
  });

  it("leaves the reader where they went while the later lines were on their way", async () => {
    const { entryId } = await tell({ when: null });
    await server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, when: null, words: "From an aunt" } });
    await drink(server, bottle, 101);
    await open();
    const read = later();
    server.next = [read.wait];
    await act(async () => button("Show later lines")!.focus());
    await press("Show later lines");
    const said = document.querySelector("summary")!;
    await act(async () => said.focus());
    await read.go();
    expect([lines().length > 100, document.activeElement === said]).toEqual([true, true]);
  });

  it("goes on at the corrected line when the one with the focus was corrected on another device", async () => {
    const correct = (entryId: string, words: string) => server.run(ana, { kind: "correct_claim", bottleId: bottle, entryId, claim: { ...GIFT, words } });
    const { entryId } = await correct((await tell()).entryId, "From an aunt");
    await open();
    await act(async () => document.querySelector("summary")!.focus());
    await correct(entryId, "From an uncle");
    await comeBack();
    expect([document.activeElement, document.activeElement?.textContent?.includes("From an uncle")]).toEqual([lines().find((line) => line.querySelector("details")), true]);
  });

  it("sends a visitor to sign in and back to this bottle", async () => {
    server.signedIn = null;
    const page = await open();
    expect(headings()).toEqual(["Bottle history"]);
    expect(page.querySelector("a")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/bottles?id=${bottle}`)}`);
    await cleanup();
    await mount(<BottleHistory bottleId={bottle} tenantId={uuid(900)} />);
    await settle();
    expect(document.querySelector("a")?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/bottles?id=${bottle}&tenantId=${uuid(900)}`)}`);
    expect(server.reads).toEqual([]);
  });
});

describe("when there is nothing to show", () => {
  it.each([null, "", "not-an-id"])("asks for a bottle when the address names none (%s), and reads nothing", async (bottleId) => {
    const page = await open(bottleId);
    expect(text()).toContain("This address doesn’t name a bottle.");
    expect(page.querySelector("a")?.getAttribute("href")).toBe("/pilot/collection");
    expect(server.reads).toEqual([]);
  });

  it("says the same for somebody else's bottle and one that doesn't exist", async () => {
    const [theirs] = server.bottles.add(actorOf(bo), { ...TINTO, place: HOME });
    await open(theirs);
    const seen = text();
    await cleanup();
    await open(uuid(999));
    expect(seen).toContain("We can't find this bottle in your collection.");
    expect(text()).toBe(seen);
  });

  it.each([
    ["not_ready", 503, "This part of Terroir is not ready yet."], ["BOTTLES_NOT_FOUND", 404, "We can't find this bottle in your collection."],
    ["SETUP_ACTOR_DISABLED", 403, "This account is turned off, so we can’t show its bottles."],
  ])("shows the way on after %s, and no second try that can't help", async (code, status, words) => {
    server.next = [fails(code, status)];
    const page = await open();
    expect(text()).toContain(words);
    expect(button("Try again")).toBeUndefined();
    expect(page.querySelector("a")?.getAttribute("href")).toBe("/pilot/collection");
  });

  it("never repeats words about saving for a read", async () => {
    server.next = [fails("BOTTLES_CHANGED", 409)];
    await open();
    expect(alerts()).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
    await press("Try again");
    expect(alerts()).toEqual(["We couldn’t load this. Try again to start from the first line."]);
    server.next = [fails("BOTTLES_NOT_FOUND", 404)];
    await press("Try again");
    // The heading has the focus, before and after the answer.
    expect([alerts(), document.activeElement]).toEqual([["We can't find this bottle in your collection."], document.querySelector("h1")]);
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  });

  it("stops waiting for a read that never ends, and says so", async () => {
    vi.useFakeTimers();
    try {
      server.next = [new Promise(() => {})];
      await mount(<BottleHistory bottleId={bottle} />);
      for (const ms of [0, READ_LIMIT_MS - 1]) await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      expect([status(), alerts()]).toEqual(["Loading…", []]);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(alerts()).toEqual(["We couldn’t load this. Check the connection, then try again."]);
    } finally { vi.useRealTimers(); }
  });

  it("never shows an answer that was made for another account, or one it can't read", async () => {
    const answer = await server.bottles.as(ana).read({ view: "bottle", id: bottle });
    const body = answer.ok ? answer.value : null;
    for (const wrong of [{ version: 1, accountId: bo, view: "bottle", body }, { version: 1, accountId: ana, view: "bottle", body: { ...body, rows: [{ kind: "sold" }] } }]) {
      server.next = [0, 1, 2].map(() => Response.json(wrong));
      await open();
      expect(text()).not.toContain("Tinto");
      expect(alerts()).toHaveLength(1);
      await cleanup();
    }
  });
});
