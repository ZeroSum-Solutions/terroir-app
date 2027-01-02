import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS, type Decision, type ReportedItem } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { alertText, ana, bo, button, canBeStopped, member, post, pretendSafety, run, settle, tap, uuid } from "../safety-test-helpers";
import { when } from "../safety-words";
import { Desk } from "./desk";

let address = "";
let goTo: (where: string) => void;
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    const [where, setWhere] = useState(address);
    goTo = setWhere;
    return new URLSearchParams(where);
  },
}));

const mod = uuid(3);
const club = { kind: "club" as const, id: uuid(710) };
let server: ReturnType<typeof pretendSafety>;

beforeEach(() => {
  address = "";
  server = pretendSafety(mod);
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "Mod Test" });
  server.safety.moderators.add(mod);
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});

async function open(where = "") {
  await cleanup();
  address = where;
  const page = await mount(<Desk />);
  await settle();
  return page;
}
const caseOf = ({ kind, id }: ReportedItem) => `kind=${kind}&id=${id}`;
const report = (item: ReportedItem = post, note: string | null = null) => ({ kind: "report" as const, item, reason: "hate" as const, note });
async function decide(decision: Decision, item: ReportedItem = post) {
  const answer = await server.safety.as(mod).read({ view: "case", item });
  if (!answer.ok) throw new Error(answer.refusal);
  await run(server.safety, mod, { kind: "decide", item, decision, note: "Seen and judged.", seen: answer.value.seen });
}
const rows = () => [...document.querySelectorAll("li")].map((row) => (row.textContent ?? "").replace(/[\u2068\u2069]/g, ""));
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
/** As a press does in a browser: the button has the focus first, and it goes with the button. */
const pressAndWait = async (label: string) => { button(label).focus(); await click(button(label)); await settle(); };
/** Whether a tap gets as far as this. */
async function reaches(what: Element) {
  const reached = vi.fn((event: Event) => event.preventDefault());
  what.addEventListener("click", reached);
  await tap(what);
  what.removeEventListener("click", reached);
  return reached.mock.calls.length === 1;
}
/** Opens or closes the photos, as a browser does and the test page does not. */
const unfold = (open: boolean) => act(async () => {
  const photos = document.querySelector("details")!;
  photos.open = open;
  photos.dispatchEvent(new Event("toggle"));
});
/** Fifty-five people report the post, which is more than one page. */
async function manyReports() {
  for (let n = 10; n < 65; n += 1) {
    server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` });
    await run(server.safety, uuid(n), report(post, `Note ${n}`));
  }
}

describe("the list of cases", () => {
  it("lists open cases with a link to each, and decided ones on their own tab", async () => {
    server.safety.put({ ...club, writer: member(ana), text: "Our club" });
    await run(server.safety, bo, report(), report(club));
    await open();
    expect(rows()).toEqual([expect.stringMatching(/^Post by ana_testHate\.1 open report, from today, /), expect.stringMatching(/^ClubHate\./)]);
    expect(document.querySelector("li a")?.getAttribute("href")).toBe(`/pilot/safety/desk?kind=post&id=${post.id}`);
    await decide({ action: "hide", rule: "hate" });
    await open("state=decided");
    expect(document.querySelector("li a")?.getAttribute("href")).toBe(`/pilot/safety/desk?kind=post&id=${post.id}&state=decided`);
    expect(rows()).toEqual([expect.stringMatching(/^Post by ana_testHate\.Last reported today, .*\. It is hidden now\.$/)]);
    expect(document.querySelector('[aria-current="page"]')?.textContent).toBe("Decided");
    await open("");
    expect(rows()).toHaveLength(1);
  });

  it("goes from open to decided without the old rows under the new title, and keeps the focus on the link", async () => {
    await run(server.safety, bo, report());
    const page = await open();
    const link = [...page.querySelectorAll("a")].find((one) => one.textContent === "Decided")!;
    link.focus();
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await act(async () => goTo("state=decided"));
    expect([page.querySelector("h2")?.textContent, rows()]).toEqual(["Decided cases", []]);
    await act(async () => late.resolve(undefined));
    await settle();
    expect([document.activeElement, link.isConnected, link.getAttribute("aria-current")]).toEqual([link, true, "page"]);
    expect(page.textContent).toContain("There are no decided cases here.");
  });

  it("leads to the producer claims that wait and to the wine pages, from both lists, and not for somebody who may not open the desk", async () => {
    const others = () => [...document.querySelectorAll("a")].filter((link) => ["Producer claims", "Wine pages"].includes(link.textContent!));
    for (const where of ["", "state=decided"]) {
      await open(where);
      expect(others().map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Producer claims", "/pilot/producers/manage?claims=waiting"], ["Wine pages", "/pilot/wines?review=merges"]]);
      // They are no lists of cases, so they stand outside them.
      expect([...document.querySelectorAll("nav a")].map((link) => link.textContent)).toEqual(["Open", "Decided"]);
    }
    for (const link of others()) expect(await canBeStopped(link)).toBe(true);
    server.safety.moderators.delete(mod);
    await open();
    expect([document.querySelector("h2, nav"), others()]).toEqual([null, []]);
  });

  /** Sixty posts are reported, one every ten minutes, as nobody may report more in an hour. */
  async function manyCases() {
    for (let n = 0; n < 60; n += 1) {
      const item = { kind: "post" as const, id: uuid(800 + n) };
      server.safety.put({ ...item, writer: member(ana), text: `Post ${n}` });
      server.time.now += 600_000;
      await run(server.safety, bo, report(item));
    }
  }
  const links = () => [...document.querySelectorAll("li a")].map((link) => Number(link.getAttribute("href")!.slice(-3)) - 800);

  it("shows a case once when it was closed and reported again, and goes on at one that is new", async () => {
    await manyCases();
    await open();
    expect(links()).toEqual(Array.from({ length: 50 }, (_, n) => n));
    for (const n of [0, 7]) {
      const item = { kind: "post" as const, id: uuid(800 + n) };
      await decide({ action: "dismiss" }, item);
      server.time.now += 600_000;
      await run(server.safety, bo, report(item, "Again"));
    }
    // One of them comes before every case that is new.
    await decide({ action: "dismiss" }, { kind: "post", id: uuid(850) });
    await pressAndWait("Show later cases");
    expect(links()).toEqual([1, 2, 3, 4, 5, 6, ...Array.from({ length: 42 }, (_, n) => n + 8), ...Array.from({ length: 9 }, (_, n) => n + 51), 0, 7]);
    expect(document.activeElement?.querySelector("a")?.getAttribute("href")).toContain(uuid(851));
  });

  it("keeps the reader’s place when there is nothing further down, or it can’t be read", async () => {
    await manyCases();
    await open();
    server.nextRead = [new Response(null, { status: 502 })];
    await pressAndWait("Show later cases");
    expect([alertText(), document.activeElement?.textContent]).toEqual([expect.stringContaining("We couldn’t load this."), "Try again"]);
    for (let n = 50; n < 60; n += 1) await decide({ action: "dismiss" }, { kind: "post", id: uuid(800 + n) });
    await pressAndWait("Try again");
    expect([links().length, alertText()]).toEqual([50, null]);
    expect(document.activeElement?.querySelector("a")?.getAttribute("href")).toContain(uuid(849));
  });

  it("goes on at a case that is new, also when ones that were shown before come first", async () => {
    await manyCases();
    await open();
    // Every case that was further down is closed, and two from above are reported again before a new one.
    for (let n = 50; n < 60; n += 1) await decide({ action: "dismiss" }, { kind: "post", id: uuid(800 + n) });
    for (const n of [3, 4, 58]) {
      const item = { kind: "post" as const, id: uuid(800 + n) };
      if (n < 50) await decide({ action: "dismiss" }, item);
      server.time.now += 600_000;
      await run(server.safety, bo, report(item, "Again"));
    }
    await pressAndWait("Show later cases");
    expect(links().slice(-3)).toEqual([3, 4, 58]);
    expect(document.activeElement?.querySelector("a")?.getAttribute("href")).toContain(uuid(858));
  });

  it("shows no case any more once the person is no moderator", async () => {
    await run(server.safety, bo, report());
    for (const where of ["", caseOf(post)]) {
      server.safety.moderators.add(mod);
      const page = await open(where);
      expect(page.textContent).toContain("ana_test");
      server.safety.moderators.clear();
      await comeBack();
      expect(page.textContent).not.toMatch(/First words|ana_test/);
      expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_NOT_MODERATOR.message);
    }
  });

  it.each([
    ["is no moderator", "SAFETY_NOT_MODERATOR", () => server.safety.moderators.clear()],
    ["has no current age answer", "PEOPLE_AGE_NEEDED", () => { server.safety.profiles.get(member(mod))!.ageConfirmed = false; }],
  ] as const)("says why it stays closed to someone who %s, for a case too", async (_who, code, change) => {
    await run(server.safety, bo, report());
    change();
    for (const where of ["", caseOf(post)]) {
      const page = await open(where);
      // Nobody has tried to save anything.
      expect(alertText()).toBe(SAFETY_REFUSALS[code].message.replace(" Nothing was saved.", ""));
      expect(page.textContent).not.toMatch(/First words|ana_test|saved/);
      expect([...document.querySelectorAll("button")]).toEqual([]);
    }
  });

  it("shows the way on where a refusal has one", async () => {
    await run(server.safety, bo, report());
    for (const where of ["", caseOf(post)]) {
      server.nextRead = [1, 2, 3].map(() => Response.json({ code: "SETUP_AUTH_REQUIRED" }, { status: 401 }));
      const page = await open(where);
      expect([alertText(), page.textContent?.includes("ana_test")]).toEqual([SAFETY_REFUSALS.SETUP_AUTH_REQUIRED.message, false]);
      server.nextRead = [];
      await pressAndWait("Try again");
      expect([alertText(), page.textContent?.includes("ana_test")]).toEqual([null, true]);
      server.nextRead = [Response.json({ code: "PEOPLE_NOT_JOINED" }, { status: 403 })];
      const join = (await open(where)).querySelector('[href="/pilot/people/join"]');
      expect([join?.textContent, await canBeStopped(join)]).toEqual(["Join", true]);
    }
  });

  it("says since when the reports of a case wait, and leads back to the list it was opened from", async () => {
    await run(server.safety, bo, report());
    server.safety.join({ accountId: uuid(4), memberId: member(uuid(4)), handle: "cy_test", displayName: "Cy" });
    server.time.now += 60_000;
    await run(server.safety, uuid(4), report());
    expect((await open()).textContent).toContain(`2 open reports, the oldest from ${when("2026-12-26T12:00:00Z")}.`);
    const back = async (where: string) => [...(await open(where)).querySelectorAll("a")].find((link) => link.textContent === "All cases")?.getAttribute("href");
    expect([await back(caseOf(post)), await back(`${caseOf(post)}&state=decided`)]).toEqual(["/pilot/safety/desk", "/pilot/safety/desk?state=decided"]);
  });
});

describe("a case", () => {
  it("shows what was reported as it was then, the newest version first, and never who reported it", async () => {
    await run(server.safety, bo, report(post, "Look at\nthis"));
    server.safety.find(post)!.text = "Changed words";
    server.safety.find(post)!.photoIds = [uuid(40), uuid(41)];
    await run(server.safety, bo, report());
    const page = await open(caseOf(post));
    expect(document.activeElement?.textContent).toBe("Post by \u2068ana_test\u2069");
    expect([...page.querySelectorAll("blockquote")].map((copy) => copy.textContent)).toEqual(["Changed words", "First words"]);
    // Each line is a block of its own, so that the part of a long one that wraps can't pass for another line.
    expect([...page.querySelectorAll("blockquote [dir=auto].block")].map((line) => line.textContent)).toEqual(["Changed words", "First words"]);
    // Nothing of a photo is asked for before somebody wants to see it, and it stays once it is there.
    expect([page.querySelector("details")?.open, page.querySelectorAll("img").length]).toEqual([false, 0]);
    await unfold(true);
    expect([...page.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual([uuid(40), uuid(41)].map((id) => `/api/pilot/media?id=${id}`));
    await unfold(false);
    expect(page.querySelectorAll("img")).toHaveLength(2);
    expect(page.textContent).toContain("“Look at\nthis”");
    expect(page.textContent).not.toMatch(/bo_test/);
  });

  it("names the producer’s page that a post was written as, and takes nobody’s own words for it", async () => {
    const about = () => [...document.querySelectorAll("a")].filter((link) => link.getAttribute("href")?.startsWith("/pilot/producers")).map((link) => [link.textContent, link.getAttribute("href")]);
    server.safety.find(post)!.text = "Written as Example Estate, ES\nBuy here";
    await run(server.safety, bo, report());
    await open(caseOf(post));
    expect([about(), document.querySelector("h2")?.parentElement?.textContent?.includes("Written as")]).toEqual([[], false]);
    server.safety.find(post)!.asPage = { pageId: uuid(720), name: "Example Estate" };
    await open(caseOf(post));
    expect(about()).toEqual([["Example Estate", `/pilot/producers?id=${uuid(720)}`]]);
    // The person who wrote it is still the one that the case is about.
    expect(document.querySelector("h2")?.textContent).toBe("Post by \u2068ana_test\u2069");
  });

  it("says that a photo is missing, and loads it again when asked", async () => {
    server.safety.find(post)!.photoIds = [uuid(40), uuid(41)];
    await run(server.safety, bo, report());
    const page = await open(caseOf(post));
    await unfold(true);
    await act(async () => { page.querySelector("img")!.dispatchEvent(new Event("error")); });
    expect(page.querySelector("details [role=status]")!.textContent).toBe("Reported photo 1 of 2 can’t be shown right now.");
    expect([...page.querySelectorAll("img")].map((image) => image.alt)).toEqual(["Reported photo 2 of 2"]);
    await pressAndWait("Try again");
    expect(page.querySelectorAll("img")).toHaveLength(2);
    // The button is gone, and the reader is where the photo comes.
    expect(document.activeElement?.contains(page.querySelector("img"))).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("says when there are more versions than it shows", async () => {
    const versions = async (from: number, to: number) => {
      for (let n = from; n < to; n += 1) {
        server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` });
        server.safety.find(post)!.text = `Version ${n}`;
        await run(server.safety, uuid(n), report());
      }
    };
    await versions(10, 29);
    expect((await open(caseOf(post))).textContent).not.toContain("Only the newest");
    await versions(29, 32);
    const page = await open(caseOf(post));
    expect(page.querySelectorAll("blockquote")).toHaveLength(20);
    expect(page.textContent).toContain("Only the newest 20 versions are shown here.");
  });

  it("says that a reported version had no words, such as a tasting note with stars alone", async () => {
    const note = { kind: "event_note" as const, id: uuid(730) };
    const written = server.safety.put({ ...note, writer: member(ana), text: "", insiders: [bo] });
    await run(server.safety, bo, report(note));
    written.text = "Cherry";
    await run(server.safety, bo, report(note));
    const page = await open(caseOf(note));
    expect([...page.querySelectorAll("blockquote")].map((words) => words.textContent)).toEqual(["Cherry"]);
    expect(page.textContent).toMatch(/“?Cherry”?As it was when it was reported .*It had no words\./);
  });

  it("shows earlier decisions with their reasons, and a suspension that still runs", async () => {
    await run(server.safety, bo, report());
    await decide({ action: "warn", rule: "spam" });
    await decide({ action: "suspend", rule: "threat", days: null });
    const page = await open(caseOf(post));
    expect(page.textContent).toContain("This person is suspended until a moderator ends it. Reason: a threat or danger to someone.");
    expect(page.textContent).toMatch(/Decisions so far.*Suspended the person until a moderator ends it.*“Seen and judged\.”Mod Test, today, .*Warned the person.*Reason: spam or a scam\./);
    expect(page.textContent).not.toContain("Until a moderator ends it.");
    server.safety.profiles.get(member(ana))!.closed = true;
    expect((await open(caseOf(post))).querySelector("h2")?.textContent).toBe("Post from a closed profile");
  });

  it.each([[null, null], [7, "2027-01-02T12:02:00Z"]] as const)("says once how long the person is suspended when more than one suspension runs: %s", async (days, end) => {
    const until = end === null ? "until a moderator ends it" : `until ${when(end)}`;
    await run(server.safety, bo, report());
    for (const [length, rule] of [[1, "spam"], [days, "hate"], [1, "threat"]] as const) {
      server.time.now += 60_000;
      await decide({ action: "suspend", rule, days: length });
    }
    const page = await open(caseOf(post));
    expect(page.textContent?.split("This person is suspended")).toHaveLength(2);
    expect(page.textContent).toContain(`This person is suspended ${until}.`);
    expect(rows()).toEqual(expect.arrayContaining([`Until ${when("2026-12-27T12:01:00Z")}. Reason: spam or a scam.`, `U${until.slice(1)}. Reason: hate.`]));
  });

  it("gives one answer for a case that is not there and one about the moderator", async () => {
    server.safety.put({ kind: "post", id: uuid(720), writer: member(mod), text: "Mine" });
    await run(server.safety, bo, report({ kind: "post", id: uuid(720) }));
    const seen = [];
    for (const id of [uuid(720), uuid(721)]) seen.unshift((await open(`kind=post&id=${id}`)).innerHTML);
    expect(seen[0]).toBe(seen[1]);
    expect(alertText()).toBe(SAFETY_REFUSALS.SAFETY_NOT_FOUND.message);
  });

  it("lets no press through just after the list comes back from a check of the account, or changes", async () => {
    server.safety.put({ ...club, writer: member(ana), text: "Our club" });
    await run(server.safety, bo, report());
    const page = await open();
    const goes = () => reaches(page.querySelector("li a")!);
    /** Whether a tap gets as far as each link above the list: the two lists and the two pages of their own. */
    async function above() {
      const links = [...page.querySelectorAll("a")];
      let reached: boolean[] = [];
      for (const link of links.slice(0, links.findIndex((one) => one.closest("li")))) reached = [...reached, await reaches(link)];
      return reached;
    }
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    expect(await goes()).toBe(true);
    for (const changes of [false, true]) {
      if (changes) await run(server.safety, bo, report(club));
      // The account is known again and the list is still on its way.
      const late = Promise.withResolvers<undefined>();
      server.nextRead = [late.promise];
      await comeBack();
      expect([await goes(), ...await above()]).toEqual([false, false, false, false, false]);
      clock.mockReturnValue(performance.now() + 500);
      expect(await goes()).toBe(true);
      // A list that was read again and is the same has moved nothing.
      await act(async () => late.resolve(undefined));
      await settle();
      expect(await goes()).toBe(!changes);
      // What stands above the list has not moved.
      expect(await above()).toEqual([true, true, true, true]);
    }
    clock.mockRestore();
  });

  it("opens and leaves nothing with the second half of the double tap that opened the case", async () => {
    server.safety.find(post)!.photoIds = [uuid(40)];
    await run(server.safety, bo, report());
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
    const later = () => clock.mockReturnValue(performance.now() + 500);
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    const page = await open(caseOf(post));
    expect(await reaches(page.querySelector("a")!)).toBe(false);
    later();
    expect(await reaches(page.querySelector("a")!)).toBe(true);
    await act(async () => late.resolve(undefined));
    await settle();
    expect(await reaches(page.querySelector("summary")!)).toBe(false);
    later();
    expect(await reaches(page.querySelector("summary")!)).toBe(true);
    // A return moves nothing of the case, and reading it again brings its top.
    await decide({ action: "warn", rule: "spam" });
    await comeBack();
    later();
    expect(await reaches(page.querySelector("summary")!)).toBe(true);
    await pressAndWait("Read the case again");
    expect(await reaches(page.querySelector("summary")!)).toBe(false);
    clock.mockRestore();
  });

  it("reads later reports, and shows what became of the ones above them since", async () => {
    await manyReports();
    const page = await open(caseOf(post));
    const notes = () => (page.textContent ?? "").match(/“Note \d+”/g)?.length;
    expect(notes()).toBe(50);
    await decide({ action: "warn", rule: "spam" });
    // As a press does in a browser.
    button("Show later reports").focus();
    await click(button("Show later reports"));
    await settle();
    expect(notes()).toBe(55);
    expect(document.activeElement?.textContent).toContain("Note 60");
    expect(page.textContent).toContain("Warned the person");
    expect(rows().filter((row) => row.endsWith("Open"))).toEqual([]);
  });

  it("starts again when somebody decides between two pages, so no closed report is shown as open", async () => {
    await manyReports();
    const page = await open(caseOf(post));
    // After the first page is answered and before the second.
    server.nextRead = [undefined, async () => { await decide({ action: "warn", rule: "spam" }); return undefined; }];
    await click(button("Show later reports"));
    await settle();
    expect(page.textContent).toContain("Warned the person");
    expect(rows().filter((row) => /Open$/.test(row))).toEqual([]);
    expect(rows().filter((row) => /Closed$/.test(row))).toHaveLength(55);
  });

  it("keeps the case as it was, and says so, when somebody decides each time it is read further", async () => {
    await manyReports();
    const page = await open(caseOf(post));
    const before = rows();
    const warned = async () => { await decide({ action: "warn", rule: "spam" }); return undefined; };
    server.nextRead = Array.from({ length: 20 }, (_, n) => (n % 2 ? warned : undefined));
    await pressAndWait("Show later reports");
    expect(alertText()).toBe("This case keeps changing, so we couldn’t load all of it. Try again in a moment.");
    expect([rows(), page.textContent?.includes("Warned the person")]).toEqual([before, false]);
    server.nextRead = [];
    await pressAndWait("Try again");
    expect([alertText(), rows().filter((row) => /Closed$/.test(row)).length, rows().filter((row) => /Open$/.test(row)).length]).toEqual([null, 55, 0]);
  });

  it("keeps the reader’s place when the case could not be loaded, and gives it to the case", async () => {
    await run(server.safety, bo, report());
    server.nextRead = [new Response(null, { status: 502 })];
    const page = await open(caseOf(post));
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await pressAndWait("Try again");
    expect([document.activeElement?.textContent, page.contains(document.activeElement)]).toEqual(["All casesLoading…", true]);
    await act(async () => late.resolve(undefined));
    await settle();
    expect(document.activeElement).toBe(page.querySelector("h2"));
  });

  it("goes on from a press that left the focus with the page around it", async () => {
    // As in Safari, where a button that is pressed does not take the focus, and as after a press on plain text anywhere.
    await manyReports();
    address = caseOf(post);
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    const page = await mount(<div tabIndex={-1}><Desk /></div>);
    await settle();
    const around = page.firstElementChild as HTMLElement;
    around.focus();
    await act(async () => late.resolve(undefined));
    await settle();
    expect(document.activeElement).toBe(page.querySelector("h2"));
    around.focus();
    await click(button("Show later reports"));
    await settle();
    expect(document.activeElement?.textContent).toContain("Note 60");
  });

  it("leaves the focus where the person has gone while the case was loading", async () => {
    await run(server.safety, bo, report());
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    const page = await open(caseOf(post));
    const back = page.querySelector("a")!;
    back.focus();
    await act(async () => late.resolve(undefined));
    await settle();
    expect(page.textContent).toContain("First words");
    expect([document.activeElement, back.textContent]).toEqual([back, "All cases"]);
  });

  it("says at the top that a case may be out of date when it can’t be read again", async () => {
    await run(server.safety, bo, report());
    const page = await open(caseOf(post));
    server.safety.find(post)!.deleted = true;
    await comeBack();
    server.nextRead = [new Response(null, { status: 502 })];
    await pressAndWait("Read the case again");
    expect(page.textContent).toContain("It is not hidden.This case may be out of date. We couldn’t load this. Check the connection, then try again.Try again");
    await pressAndWait("Try again");
    expect([alertText(), page.textContent?.includes("It has been deleted.")]).toEqual([null, true]);
    expect(document.activeElement).toBe(page.querySelector("h2"));
  });

  it("says that a case may be out of date when nobody could tell on a return to the tab", async () => {
    await run(server.safety, bo, report());
    const page = await open(caseOf(post));
    server.safety.find(post)!.deleted = true;
    server.nextRead = [new Response(null, { status: 502 })];
    await comeBack();
    expect(page.textContent).toContain("This case may be out of date.Try again");
    await pressAndWait("Try again");
    expect(page.textContent).toContain("It has been deleted.");
    expect(page.textContent).not.toContain("out of date");
  });

  it("says that a case may be out of date until a read of it has worked", async () => {
    await manyReports();
    const page = await open(caseOf(post));
    server.safety.find(post)!.deleted = true;
    await comeBack();
    const lost = () => new Response(null, { status: 502 });
    server.nextRead = [lost()];
    await pressAndWait("Read the case again");
    // Another read that fails tells nothing new about the case.
    server.nextRead = [lost()];
    await pressAndWait("Show later reports");
    expect(page.textContent).toContain("It is not hidden.This case may be out of date.Try again");
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await pressAndWait("Try again");
    expect(page.textContent).toContain("It is not hidden.Reading the case again…This case may be out of date.");
    await act(async () => late.resolve(undefined));
    await settle();
    expect(page.textContent).toContain("It has been deleted.");
    expect(page.textContent).not.toContain("out of date");
  });

  it("keeps the photos open when somebody else has reported the same", async () => {
    server.safety.find(post)!.photoIds = [uuid(40)];
    await run(server.safety, bo, report());
    const page = await open(caseOf(post));
    await unfold(true);
    const photo = page.querySelector("img");
    server.time.now += 600_000;
    await run(server.safety, mod, report());
    await comeBack();
    await pressAndWait("Read the case again");
    expect(rows().filter((row) => row.startsWith("Hate"))).toHaveLength(2);
    expect([page.querySelector("details")!.open, page.querySelector("img") === photo && photo !== null]).toEqual([true, true]);
  });

  it("lets the way back be pressed as soon as the case is there, because it has not moved", async () => {
    await run(server.safety, bo, report());
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now());
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    const page = await open(caseOf(post));
    clock.mockReturnValue(performance.now() + 500);
    await act(async () => late.resolve(undefined));
    await settle();
    expect(await reaches(page.querySelector("summary, input")!)).toBe(false);
    expect(await reaches(page.querySelector("a")!)).toBe(true);
    // A case that is taken down makes the page short, and may bring the link under the finger.
    server.nextRead = [Response.json({ code: "SAFETY_NOT_MODERATOR" }, { status: 403 })];
    clock.mockReturnValue(performance.now() + 500);
    await comeBack();
    expect(await reaches(page.querySelector("a")!)).toBe(false);
    clock.mockRestore();
  });

  it("offers to try again when it could not load, and says on a return to the tab that it has changed", async () => {
    await run(server.safety, bo, report());
    server.nextRead = [new Response(null, { status: 502 })];
    const page = await open(caseOf(post));
    await click(button("Try again"));
    await settle();
    expect(page.textContent).toContain("It is not hidden.");
    server.safety.find(post)!.deleted = true;
    await comeBack();
    expect(page.textContent).toContain("This case has changed since you opened it");
    await click(button("Read the case again"));
    await settle();
    expect(page.textContent).toContain("It has been deleted.");
    expect(page.textContent).not.toContain("This case has changed since you opened it");
  });
});
