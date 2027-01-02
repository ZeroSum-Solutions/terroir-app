import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS, type Decision } from "@/domains/pilot/safety/port";
import { requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";

import { MySafety } from "./my-safety";
import { noticeWords } from "./safety-words";
import { alertText, ana, bo, button, canBeStopped, member, post, pretendSafety, run, settle, tap, uuid } from "./safety-test-helpers";

const mod = uuid(3);
let server: ReturnType<typeof pretendSafety>;

beforeEach(() => {
  server = pretendSafety();
  server.safety.join({ accountId: mod, memberId: member(mod), handle: "mod_test", displayName: "mod_test" });
  server.safety.moderators.add(mod);
});
afterEach(async () => {
  await cleanup();
  // The page remembers whose it was.
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open() {
  const page = await mount(<MySafety />);
  await settle();
  return page;
}
const section = (title: string) => [...document.querySelectorAll("section")].find((one) => one.querySelector("h2")?.textContent === title)!;
const rows = (title: string) => [...section(title).querySelectorAll("li")].map((row) => row.textContent ?? "");
/** What the list says about what was just done, without the marks around a name. */
const said = (title: string) => section(title).querySelector('[role="status"]')?.textContent?.replace(/[\u2068\u2069]/g, "");
const press = async (name: string) => { await click(button(name)); await settle(); };
const block = (n: number) => ({ kind: "block" as const, memberId: member(uuid(n)) });
const mute = (n: number) => ({ kind: "mute" as const, memberId: member(uuid(n)) });
/** "Person 10" and so on, up to but not `to`. */
const people = (to: number) => { for (let n = 10; n < to; n += 1) server.safety.join({ accountId: uuid(n), memberId: member(uuid(n)), handle: `h${n}`, displayName: `Person ${n}` }); };
const comeBack = async () => { await act(async () => requestPilotVisibilityCheck()); await settle(); };
const focused = () => document.activeElement;
/** A button of the question that is open. */
const questioned = (words: string) => [...document.querySelectorAll('[role="group"] button')].find((one) => one.textContent === words)!;
/** An answer to one read that is not the port's. */
const page = (view: string, body: unknown) => Response.json({ version: 1, accountId: bo, view, body });
const failure = () => new Response("<html>", { status: 502 });
async function decide(decision: Decision) {
  const answer = await server.safety.as(mod).read({ view: "case", item: post });
  if (!answer.ok) throw new Error(answer.refusal);
  await run(server.safety, mod, { kind: "decide", item: post, decision, note: "Seen.", seen: answer.value.seen });
}

describe("who the page is for", () => {
  it("sends a visitor to sign in, and reads nothing", async () => {
    server.signedIn = null;
    const page = await open();
    expect(page.querySelector("a")?.getAttribute("href")).toBe("/login");
    expect(server.reads).toEqual([]);
  });

  it("says once that the part is not ready, or that the person has to join first", async () => {
    server.nextRead = [Response.json({ code: "not_ready", message: "x" }, { status: 503 })];
    const page = await open();
    expect(page.textContent).toBe("This part of Terroir is not ready yet.");
    expect(server.reads).toEqual(["standing"]);
    await cleanup();
    server.signedIn = uuid(4);
    window.dispatchEvent(new Event("terroir:session-changed"));
    const join = (await open()).querySelector("a");
    expect([join?.getAttribute("href"), await canBeStopped(join)]).toEqual(["/pilot/people/join", true]);
  });

  it("drops one person's lists as soon as somebody else may be here", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    const page = await open();
    expect(page.textContent).toContain("ana_test");
    server.signedIn = ana;
    await act(async () => {
      requestPilotVisibilityCheck();
      // At once, before anything is drawn again.
      expect(page.querySelector("[hidden]")?.textContent).toContain("ana_test");
    });
    await settle();
    expect(page.textContent).not.toContain("ana_test");
    expect(rows("Blocked people")).toEqual([]);
  });

  it("shows nothing from an answer that was made for another account", async () => {
    server.nextRead = [Response.json({ version: 1, accountId: ana, view: "standing", body: { moderator: false, suspension: null } })];
    const page = await open();
    // It asks who is here, and reads again for whoever that is.
    expect(server.reads.slice(0, 2)).toEqual(["standing", "standing"]);
    expect(page.textContent).toContain("Blocked people");
  });

  it("stops asking who is here when that does not help", async () => {
    const refused = () => Response.json({ code: "SETUP_AUTH_REQUIRED", message: "x" }, { status: 401 });
    server.nextRead = Array.from({ length: 40 }, refused);
    await open();
    await settle();
    expect(server.reads).toEqual(["standing", "standing"]);
    expect(alertText()).toBe(SAFETY_REFUSALS.SETUP_AUTH_REQUIRED.message);
  });

  it("shows nothing that was read before, once the server says that this person may not read it", async () => {
    await run(server.safety, bo, block(1));
    const page = await open();
    const refused = () => Response.json({ code: "SETUP_ACTOR_DISABLED", message: "x" }, { status: 403 });
    server.nextRead = [undefined, refused()];
    await comeBack();
    expect([section("Blocked people").querySelector("li"), alertText()]).toEqual([null, "This account is turned off."]);
    server.nextRead = [refused()];
    await comeBack();
    expect(page.textContent).toBe("This account is turned off.Try again");
  });

  it("says when it could not ask again whether the person is suspended", async () => {
    await open();
    server.nextRead = [failure()];
    await comeBack();
    expect(alertText()).toBe("We couldn’t load this. Check the connection, then try again.");
    expect(section("Blocked people")).toBeTruthy();
    await press("Try again");
    expect(alertText()).toBeNull();
  });
});

describe("blocks and mutes", () => {
  it("asks before it ends a block, and says what comes of it", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    await open();
    expect(rows("Blocked people")[0]).toContain("ana_test @ana_test");
    await press("Unblock ana_test");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Unblock ana_test?");
    await press("Keep the block");
    expect([server.sent.length, document.activeElement]).toEqual([0, button("Unblock ana_test")]);
    await press("Unblock ana_test");
    await click(questioned("Unblock"));
    await settle();
    expect(server.sent).toMatchObject([{ command: { kind: "unblock", memberId: member(ana) } }]);
    expect(section("Blocked people").textContent).toContain("Your block has ended.");
    expect(section("Blocked people").textContent).toContain("You haven’t blocked anyone.");
    expect(document.activeElement?.textContent).toBe("Blocked people");
  });

  it("ends a mute at once, and keeps the row when nobody knows if it was saved", async () => {
    await run(server.safety, bo, { kind: "mute", memberId: member(ana) });
    await open();
    server.next = ["lost"];
    await press("Unmute ana_test");
    expect(alertText()).toContain("we don’t know if this was saved");
    expect(rows("Muted people")).toHaveLength(1);
    // The next stop after the problem is the same person's button.
    expect(focused()).toBe(document.querySelector('[role="alert"]'));
    expect([...section("Muted people").querySelectorAll('[role="alert"], button')].map((one) => one.getAttribute("aria-label"))).toEqual([null, "Unmute ana_test"]);
    await press("Unmute ana_test");
    expect(rows("Muted people")).toEqual([]);
  });

  it("claims no more than the end of the mute, because a block may still stand", async () => {
    await run(server.safety, bo, mute(1), block(1));
    await open();
    await press("Unmute ana_test");
    expect(section("Muted people").querySelector('[role="status"]')!.textContent).toBe("Your mute has ended.");
    expect(rows("Blocked people")).toHaveLength(1);
  });

  it("goes on at the next person, and unmutes nobody with the second half of a double tap", async () => {
    people(13);
    await run(server.safety, bo, mute(10), mute(11), mute(12));
    await open();
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    await tap(button("Unmute Person 11"));
    expect(focused()?.textContent).toContain("Person 10");
    await tap(button("Unmute Person 10"));
    expect(server.sent).toHaveLength(1);
    server.next = ["lost"];
    clock.mockReturnValue(performance.now() + 500);
    await tap(button("Unmute Person 10"));
    // The problem moved the buttons.
    await tap(button("Unmute Person 12"));
    expect(server.sent).toHaveLength(2);
  });

  it("unmutes nobody when a change in the list above has just moved the buttons", async () => {
    people(13);
    await run(server.safety, bo, block(10), mute(11), mute(12));
    await open();
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    await press("Unblock Person 10");
    server.next = ["lost"];
    await click(questioned("Unblock"));
    clock.mockReturnValue(performance.now() + 500);
    await tap(button("Keep the block"));
    await tap(button("Unmute Person 12"));
    // The read that asks whether the block still stands moves nothing.
    await settle();
    clock.mockReturnValue(performance.now() + 500);
    await run(server.safety, bo, { kind: "unblock", memberId: member(uuid(10)) });
    await comeBack();
    await tap(button("Unmute Person 12"));
    expect(server.sent).toMatchObject([{ command: { kind: "unblock" } }]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(button("Unmute Person 12"));
    expect(server.sent).toHaveLength(2);
  });

  it("asks about the person whose button was pressed, also while it asks about another", async () => {
    people(12);
    await run(server.safety, bo, block(10), block(11));
    await open();
    await press("Unblock Person 10");
    await press("Unblock Person 11");
    expect(focused()?.getAttribute("aria-label")).toBe("Unblock Person 11?");
    expect(document.querySelectorAll('[role="group"]')).toHaveLength(1);
  });

  it.each([["saved but lost", true], ["lost", false]] as const)("asks whether the block still stands when the answer was %s and the person decides to keep it", async (answer, over) => {
    people(12);
    await run(server.safety, bo, block(10), block(11));
    await open();
    await press("Unblock Person 11");
    server.next = [answer];
    await click(questioned("Unblock"));
    expect(focused()).toBe(document.querySelector('[role="group"] [role="alert"]'));
    server.reads = [];
    await press("Keep the block");
    expect([rows("Blocked people").length, alertText(), server.reads]).toEqual([over ? 1 : 2, null, ["relation"]]);
    expect(said("Blocked people")).toBe(over ? "Your block of Person 11 had already ended. You can block them again on their profile." : "Your block of Person 11 still stands.");
    expect(focused()).toBe(over ? section("Blocked people").querySelector("li") : button("Unblock Person 11"));
  });

  it.each([
    ["reads the list again when it can’t find out whether the block still stands", "lost", ["relation", "blocks"]],
    ["asks nothing after a refusal", Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 }), []],
  ] as const)("%s", async (_what, answer, reads) => {
    await run(server.safety, bo, block(1));
    await open();
    await press("Unblock ana_test");
    server.next = [answer];
    await click(questioned("Unblock"));
    server.reads = [];
    server.nextRead = [failure()];
    await press("Keep the block");
    expect([server.reads, rows("Blocked people").length, alertText(), said("Blocked people")]).toEqual([reads, 1, null, ""]);
  });

  it("leaves a problem with one person alone when another one stays blocked", async () => {
    people(12);
    await run(server.safety, bo, block(10), block(11));
    await open();
    await press("Unblock Person 11");
    server.next = ["saved but lost"];
    await click(questioned("Unblock"));
    await press("Unblock Person 10");
    server.reads = [];
    await press("Keep the block");
    expect([server.reads, rows("Blocked people")]).toEqual([[], [expect.stringContaining("we don’t know if this was saved"), expect.stringContaining("Person 10")]]);
  });

  it.each([
    ["the same person is refused", "Person 11", Response.json({ code: "SAFETY_SLOW_DOWN" }, { status: 429 }), ["Person 10"], "Your mute of Person 11 had already ended. You can mute them again on their profile."],
    ["another person is unmuted", "Person 10", null, [], "Your mute of Person 11 had already ended. You can mute them again on their profile."],
  ] as const)("finds out about an answer that never came when %s next", async (_what, next, answer, left, words) => {
    people(12);
    await run(server.safety, bo, mute(10), mute(11));
    await open();
    server.next = ["saved but lost", answer];
    await press("Unmute Person 11");
    expect(rows("Muted people")).toHaveLength(2);
    await press(`Unmute ${next}`);
    expect(rows("Muted people")).toEqual(left.map((name) => expect.stringContaining(name)));
    expect(said("Muted people")).toBe(words);
  });

  it("leaves the question about one person open when the answer about another comes", async () => {
    people(12);
    await run(server.safety, bo, block(10), block(11));
    await open();
    await press("Unblock Person 11");
    server.next = ["saved but lost"];
    await click(questioned("Unblock"));
    const late = Promise.withResolvers<undefined>();
    server.nextRead = [late.promise];
    await press("Keep the block");
    expect(said("Blocked people")).toBe("Checking if your block of Person 11 still stands…");
    await press("Unblock Person 10");
    await act(async () => late.resolve(undefined));
    await settle();
    expect(rows("Blocked people")).toHaveLength(1);
    expect(focused()?.getAttribute("aria-label")).toBe("Unblock Person 10?");
  });

  it("never tells one person’s answer as another’s", async () => {
    people(12);
    await run(server.safety, bo, block(10), block(11));
    await open();
    const [first, second] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    server.next = ["lost", "saved but lost"];
    server.nextRead = [first.promise, second.promise];
    for (const name of ["Person 10", "Person 11"]) {
      await press(`Unblock ${name}`);
      await click(questioned("Unblock"));
      await press("Keep the block");
      expect(said("Blocked people")).toBe(`Checking if your block of ${name} still stands…`);
    }
    await act(async () => first.resolve(undefined));
    await settle();
    expect(said("Blocked people")).toBe("Checking if your block of Person 11 still stands…");
    await act(async () => second.resolve(undefined));
    await settle();
    expect(said("Blocked people")).toBe("Your block of Person 11 had already ended. You can block them again on their profile.");
  });

  it.each([
    ["still says that a block has ended", null, false, "Your block has ended.", "Your block has ended."],
    ["still says that a block had ended before", "saved but lost", true, "Your block of ana_test had already ended. You can block them again on their profile.", "Your block of ana_test had already ended. You can block them again on their profile."],
    ["no longer says that a block stands, because it may have ended elsewhere", "lost", true, "Your block of ana_test still stands.", ""],
  ] as const)("%s after a return to the tab", async (_what, answer, keeps, before, after) => {
    await run(server.safety, bo, block(1));
    await open();
    await press("Unblock ana_test");
    server.next = [answer];
    await click(questioned("Unblock"));
    await settle();
    if (keeps) await press("Keep the block");
    expect(said("Blocked people")).toBe(before);
    await comeBack();
    expect(said("Blocked people")).toBe(after);
  });

  it("ends no block with a tap on what was there before the page came back", async () => {
    await run(server.safety, bo, block(1));
    await open();
    await press("Unblock ana_test");
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 500);
    // The lists have not answered yet, so nothing but the page itself has come back.
    server.nextRead = Array.from({ length: 5 }, () => new Promise<undefined>(() => undefined));
    await comeBack();
    await tap(questioned("Unblock"));
    expect(server.sent).toEqual([]);
    clock.mockReturnValue(performance.now() + 500);
    await tap(questioned("Unblock"));
    expect(server.sent).toHaveLength(1);
  });

  it("leaves the focus alone when the person has gone on before the answer", async () => {
    people(62);
    await run(server.safety, bo, mute(10), mute(11), ...Array.from({ length: 52 }, (_, i) => block(10 + i)));
    await open();
    const elsewhere = section("Your reports").querySelector("h2")!;
    for (const [name, answer] of [["Show earlier blocks", undefined], ["Unmute Person 11", null], ["Unmute Person 10", "lost"]] as const) {
      const late = Promise.withResolvers<typeof answer>();
      if (answer === undefined) server.nextRead = [late.promise as Promise<undefined>]; else server.next = [late.promise as Promise<null | "lost">];
      elsewhere.blur();
      await click(button(name));
      elsewhere.focus();
      await act(async () => late.resolve(answer));
      await settle();
      expect(focused()).toBe(elsewhere);
    }
    expect([rows("Blocked people").length, rows("Muted people").length]).toEqual([52, 1]);
    expect(alertText()).toContain("we don’t know");
  });

  it("does not say that the list is empty while there is more of it", async () => {
    people(12);
    await run(server.safety, bo, mute(10), mute(11));
    const first = { memberId: member(uuid(11)), name: { handle: "h11", displayName: "Person 11" }, at: "2026-12-26T12:00:00.000000Z" };
    server.nextRead = [undefined, undefined, page("mutes", { rows: [first], next: "older" })];
    await open();
    expect(rows("Muted people")).toHaveLength(1);
    await click(button("Unmute Person 11"));
    await settle();
    expect(rows("Muted people")).toEqual([expect.stringContaining("Person 10")]);
  });

  it("does not make up a name that it was not given", async () => {
    await run(server.safety, bo, { kind: "block", memberId: member(ana) });
    server.safety.profiles.get(member(ana))!.consentWithdrawn = true;
    await open();
    expect(rows("Blocked people")[0]).toContain("We can’t show this person’s name now");
    expect(button("Unblock someone whose name we can’t show, blocked ")).toBeTruthy();
  });

  it("reads further down, goes on at the first new row, and stays that far down on a return to the tab", async () => {
    people(70);
    await run(server.safety, bo, ...Array.from({ length: 60 }, (_, i) => block(10 + i)));
    await open();
    expect(rows("Blocked people")).toHaveLength(50);
    await press("Show earlier blocks");
    expect(rows("Blocked people")).toHaveLength(60);
    expect(document.activeElement?.textContent).toContain("Person 19");
    await run(server.safety, bo, { kind: "unblock", memberId: member(uuid(69)) });
    await comeBack();
    expect(rows("Blocked people")).toHaveLength(59);
  });

  it("keeps what is shown when reading further fails, and tries again", async () => {
    people(62);
    await run(server.safety, bo, ...Array.from({ length: 52 }, (_, i) => block(10 + i)));
    await open();
    server.nextRead = [failure()];
    await press("Show earlier blocks");
    expect([alertText(), rows("Blocked people").length]).toEqual(["We couldn’t load this. Check the connection, then try again.", 50]);
    await press("Try again");
    expect([alertText(), rows("Blocked people").length]).toEqual([null, 52]);
  });
});

it("shows the way to the desk to moderators only", async () => {
  const link = () => document.querySelector('a[href="/pilot/safety/desk"]');
  await open();
  expect(link()).toBeNull();
  server.safety.moderators.add(bo);
  await comeBack();
  expect([link()?.textContent, await canBeStopped(link())]).toEqual(["Open the moderation desk", true]);
  // The desk is closed to a moderator who is suspended.
  const theirs = { kind: "post" as const, id: uuid(750) };
  server.safety.put({ ...theirs, writer: member(bo), text: "Theirs" });
  await run(server.safety, ana, { kind: "report", item: theirs, reason: "hate", note: null });
  await run(server.safety, mod, { kind: "decide", item: theirs, decision: { action: "suspend", rule: "hate", days: 1 }, note: "Mean.", seen: { reports: 1, decisions: 0, suspensions: 0 } });
  await comeBack();
  expect([document.body.textContent?.includes("Your account is suspended"), link()]).toEqual([true, null]);
});

describe("reports and decisions", () => {
  it("shows what came of a report, and never what was reported or who wrote it", async () => {
    await run(server.safety, bo, { kind: "report", item: post, reason: "hate", note: "Line one\nLine two" });
    await open();
    expect(rows("Your reports")[0]).toContain("A post: hate“Line one\nLine two”Waiting for a moderator.Reported");
    expect(rows("Your reports")[0]).not.toMatch(/First words|ana_test/);
    await decide({ action: "hide", rule: "hate" });
    await comeBack();
    expect(rows("Your reports")[0]).toMatch(/A moderator acted on it\..*Closed /);
  });

  it("tells a person what was decided about them, and that they are suspended", async () => {
    await run(server.safety, bo, { kind: "report", item: post, reason: "hate", note: null });
    await decide({ action: "warn", rule: "hate" });
    await decide({ action: "suspend", rule: "threat", days: null });
    server.signedIn = ana;
    const page = await open();
    expect(page.textContent).toContain("Your account is suspended until a moderator ends it.");
    expect(page.textContent).toContain("You can still read, export your data and leave. Others might not see your open listings until it ends.");
    expect(rows("Decisions about you").map((row) => row.replace(/ from .*?\. ?/, " from then. "))).toEqual([
      expect.stringContaining("A moderator suspended your account until a moderator ends it, because of your post from then. Reason: a threat or danger to someone."),
      expect.stringContaining("A moderator warned you about your post from then. Reason: hate."),
    ]);
    expect(page.textContent).not.toMatch(/mod_test|bo_test|Seen\./);
  });

  it("does not say that something is hidden, because a later decision may have brought it back", async () => {
    await run(server.safety, bo, { kind: "report", item: post, reason: "hate", note: null });
    await decide({ action: "hide", rule: "hate" });
    await decide({ action: "restore" });
    server.signedIn = ana;
    await open();
    expect(rows("Decisions about you").map((row) => row.replace(/ from .*?\. ?/, " from then. "))).toEqual([
      expect.stringMatching(/^A moderator brought back your post from then\. Decided /),
      expect.stringMatching(/^A moderator hid your post from then\. Reason: hate\.Decided /),
    ]);
  });

  it("writes an enquiry and a post as a person would", () => {
    const words = (kind: "listing_enquiry" | "post") => noticeWords({ action: "warn", kind, madeAt: null, until: null });
    expect([words("listing_enquiry"), words("post")]).toEqual(["A moderator warned you about an enquiry of yours.", "A moderator warned you about a post of yours."]);
  });
});
