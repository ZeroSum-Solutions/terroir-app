import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPeopleWorld } from "@/domains/pilot/people/fake";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { cleanup, click } from "@/test/render";
import { backToTab, button, field, installPeopleServer, later, refusal, said, server, sessionChanged, visible } from "../people.test-helper";
import { age, alertOf, canSave, CLOSED, consent, dropFocus, elsewhere, leaves, level, losesAnswers, member, offline, open, passOn, reds, send, stored, type, UNKNOWN } from "./me.test-helper";
import { ENDED } from "../use-me";
import { WORDS } from "./missing-answer";
import { MAY_ARRIVE, TOOK_BACK } from "./use-answers";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const OPENER = "Take back my agreement", YES = "Yes, take it back", KEEP = "Keep my agreement", NOT_NOW = "Not now";
const NO_ANSWER = "We didn't get an answer, so we don't know if this was saved. Check the connection and send it again. Nothing is saved twice.";
const REPEATED = "What you sent before was saved.";
const AGAIN = "What you sent before was saved. You agreed again after that. To take it back now, press the button again.";
const no = { kind: "set_consent" as const, consent: { ...consent, agreed: false } }, yes = { kind: "set_consent" as const, consent };
/** Presses with the focus on the button, as a person does. */
const press = async (page: Element, name: string) => { act(() => button(page, name).focus()); await click(button(page, name)); };
const twice = async (page: Element) => { await press(page, OPENER); await press(page, YES); };
const newTerms = () => server.world.outdate(server.account!, "consent");
const confirmAge = async (page: Element) => { field(page, "country").value = "ES"; field(page, "oldEnough").checked = true; await send(page, WORDS.age.title); };
/** Agrees again through the card at the top. */
const agree = async (page: Element, title = WORDS.withdrawn.title) => { field(page, "agreed").checked = true; await send(page, title); };

describe("taking back the agreement", () => {
  it("asks once more, and sends nothing when the person keeps it", async () => {
    const page = await open();
    expect(visible(page)).toContain("Nobody else will see your profile or what you shared, except moderators for something that was reported.");
    await press(page, OPENER);
    expect([document.activeElement?.getAttribute("role"), button(page, OPENER)]).toEqual(["group", undefined]);
    await press(page, KEEP);
    expect([document.activeElement, button(page, YES), server.sent]).toEqual([button(page, OPENER), undefined, []]);
  });

  it("closes the profile to others, says so, and asks for the agreement in its place", async () => {
    const page = await open();
    await twice(page);
    expect(server.sent).toMatchObject([{ kind: "set_consent", accountId: server.account, consent: { agreed: false } }]);
    expect(await stored()).toMatchObject({ consent: "withdrawn" });
    expect([said(page), document.activeElement?.textContent]).toEqual([[TOOK_BACK], TOOK_BACK]);
    expect([visible(page).includes(WORDS.withdrawn.line), button(page, OPENER), reds(page)]).toEqual([true, undefined, [WORDS.withdrawn.button]]);
    await agree(page);
    expect(await stored()).toMatchObject({ consent: "given" });
    expect([said(page), button(page, OPENER).textContent, button(page, YES)]).toEqual([[WORDS.withdrawn.done], OPENER, undefined]);
    await twice(page);
    expect([said(page), (await stored()).consent]).toEqual([[TOOK_BACK], "withdrawn"]);
  });

  it("works beside new terms, and beside an age that is missing", async () => {
    for (const [what, title] of [["consent", WORDS.outdated.title], ["age", WORDS.age.title]] as const) {
      const page = await open(() => server.world.outdate(server.account!, what));
      expect(page.querySelector("form")!.getAttribute("aria-label")).toBe(title);
      await twice(page);
      expect([said(page), (await stored()).consent]).toEqual([[TOOK_BACK], "withdrawn"]);
      expect(page.querySelector("form")!.getAttribute("aria-label")).toBe(what === "age" ? title : WORDS.withdrawn.title);
      await cleanup();
      server.world = createPeopleWorld();
    }
  });

  it("shows what was answered also when the page can't be read again", async () => {
    const page = await open();
    server.onSend = async (reply) => { const sent = await reply(); server.onRead = offline; return sent; };
    await twice(page);
    expect([said(page), button(page, OPENER), visible(page).includes(WORDS.withdrawn.line)]).toEqual([[TOOK_BACK], undefined, true]);
  });

  it("stops saying that nobody sees it once the agreement is given elsewhere, also while the age is asked first", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    await twice(page);
    expect(said(page)).toEqual([TOOK_BACK]);
    await elsewhere(yes);
    await backToTab();
    expect([said(page), button(page, OPENER).textContent]).toEqual([[], OPENER]);
  });

  it("leaves a save that waits for the new terms waiting", async () => {
    const page = await open();
    await type(page, "Ada of the Cellar");
    await server.world.outdate(server.account!, "consent");
    await send(page);
    await twice(page);
    expect(said(page)).toEqual([TOOK_BACK, PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message]);
  });

  it("takes the place of a yes to the new terms that got no answer, and says that this one could still arrive", async () => {
    const page = await open(newTerms);
    server.onSend = offline;
    await agree(page, WORDS.outdated.title);
    server.onSend = passOn;
    await twice(page);
    expect(said(page)).toEqual([`You took back your agreement. ${MAY_ARRIVE}`]);
    server.account = null;
    await backToTab();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, [ENDED.text]]);
  });

  it("keeps what is typed in the profile, which then waits for the agreement", async () => {
    const page = await open();
    await type(page, "Ada of the Cellar");
    await twice(page);
    expect(field(page, "displayName").value).toBe("Ada of the Cellar");
    await send(page);
    expect(said(page)).toEqual([TOOK_BACK, PEOPLE_REFUSALS.PEOPLE_CONSENT_NEEDED.message]);
    await agree(page);
    expect([field(page, "displayName").value, canSave(page)]).toEqual(["Ada of the Cellar", true]);
  });

  it("holds the page while it is on its way, and sends one for two presses", async () => {
    const page = await open();
    const answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await press(page, OPENER);
    const pressed = button(page, YES);
    await act(async () => { pressed.click(); pressed.click(); });
    expect([server.sent.length, button(page, "Saving…").disabled, button(page, NOT_NOW).disabled, await leaves()]).toEqual([1, true, true, false]);
    expect(visible(page)).toContain("Your answer is still being saved. Wait a moment, then leave.");
    await answer.release();
    expect([said(page), await leaves()]).toEqual([[TOOK_BACK], true]);
  });
});

/** On another device: the profile is closed, and the person joins again, without agreeing for longer than that. */
async function startOver() {
  await elsewhere({ kind: "delete_account", currentPassword: "an invented password" });
  await elsewhere({ kind: "join", handle: "ada_two", displayName: "Ada Example", age, consent });
  await elsewhere(no);
}

describe("beside the question about the new terms", () => {
  it("lets nobody take the agreement back while the yes to the new terms is on its way", async () => {
    const page = await open(newTerms);
    await press(page, OPENER);
    const slow = later();
    server.onSend = async (reply) => { await slow.wait; return reply(); };
    await agree(page, WORDS.outdated.title);
    expect([button(page, YES).disabled, button(page, KEEP).disabled, await leaves()]).toEqual([true, true, true]);
    await slow.release();
    expect([button(page, YES).disabled, button(page, KEEP).disabled]).toEqual([false, false]);
  });

  it("leaves the focus with someone who went on when the yes is refused", async () => {
    const page = await open(newTerms), slow = later();
    server.onSend = async () => { await slow.wait; return refusal("PEOPLE_TOO_MANY_ATTEMPTS"); };
    await agree(page, WORDS.outdated.title);
    act(() => level(page, "members").focus());
    await slow.release();
    expect([said(page).length, document.activeElement]).toEqual([1, level(page, "members")]);
  });

  it("takes the words of the last answer away when a field is what is wrong now", async () => {
    const page = await open(newTerms);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await agree(page, WORDS.outdated.title);
    expect(said(page)).toEqual([PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message]);
    field(page, "agreed").checked = false;
    await send(page, WORDS.outdated.title);
    expect([said(page), document.activeElement, server.sent.length]).toEqual([[], field(page, "agreed"), 1]);
  });

  it("makes a new answer of a yes after a no, and never the one from before it again", async () => {
    const page = await open(newTerms);
    server.onSend = losesAnswers;
    server.onRead = offline;
    await agree(page, WORDS.outdated.title);
    server.onSend = passOn;
    await twice(page);
    await agree(page, WORDS.withdrawn.title);
    expect([(await stored()).consent, new Set((server.sent as { operationKey: string }[]).map(({ operationKey }) => operationKey)).size]).toEqual(["given", 3]);
  });

  it("keeps what was said about the age when another device takes the agreement back", async () => {
    const page = await open(async () => { await server.world.outdate(server.account!, "age"); await newTerms(); });
    field(page, "country").value = "ES";
    field(page, "oldEnough").checked = true;
    await send(page, WORDS.age.title);
    expect(said(page)).toEqual([WORDS.age.done]);
    await elsewhere(no);
    await backToTab();
    expect([said(page), page.querySelector("form")!.getAttribute("aria-label")]).toEqual([[WORDS.age.done], WORDS.withdrawn.title]);
  });

  it("sends one answer at a time, because the last one to arrive stands", async () => {
    const page = await open(newTerms);
    const slow = later();
    server.onSend = async (reply) => { await slow.wait; return reply(); };
    await agree(page, WORDS.outdated.title);
    expect(button(page, OPENER).disabled).toBe(true);
    await slow.release();
    expect([said(page), button(page, OPENER).disabled, server.sent.length]).toEqual([[WORDS.outdated.done], false, 1]);
    await server.world.outdate(server.account!, "consent");
    await backToTab();
    await press(page, OPENER);
    const second = later();
    server.onSend = async (reply) => { await second.wait; return reply(); };
    await press(page, YES);
    expect(button(page, WORDS.outdated.button).disabled).toBe(true);
    await agree(page, WORDS.outdated.title);
    expect(server.sent.length).toBe(2);
    await second.release();
    expect((await stored()).consent).toBe("withdrawn");
  });

  it("hears its yes also when the question changed meanwhile, because another device took the agreement back", async () => {
    const page = await open(newTerms);
    const slow = later();
    server.onSend = async (reply) => { await slow.wait; return reply(); };
    await agree(page, WORDS.outdated.title);
    await elsewhere(no);
    await backToTab();
    expect(page.querySelector("form")!.getAttribute("aria-label")).toBe(WORDS.withdrawn.title);
    await slow.release();
    expect([said(page), (await stored()).consent, button(page, OPENER).disabled]).toEqual([[WORDS.withdrawn.done], "given", false]);
  });

  it("never takes the first reply to a yes for what is stored now", async () => {
    const page = await open(newTerms);
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await agree(page, WORDS.outdated.title);
    await elsewhere(no);
    server.onSend = passOn;
    await agree(page, WORDS.outdated.title);
    expect([said(page), document.activeElement?.textContent]).toEqual([[REPEATED], WORDS.outdated.button]);
    server.onRead = passOn;
    await backToTab();
    expect(said(page)).toEqual([`${REPEATED} It changed after that, so we need your answer again.`]);
    await agree(page);
    expect([said(page), (await stored()).consent]).toEqual([[WORDS.withdrawn.done], "given"]);
  });

  it("keeps the key of an answer without a reply when the question beside it is answered elsewhere", async () => {
    const page = await open(newTerms);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await agree(page, WORDS.outdated.title);
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    await elsewhere(yes);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await backToTab();
    await press(page, YES);
    const keys = (server.sent as { operationKey: string }[]).map(({ operationKey }) => operationKey);
    expect([keys[2] === keys[1], said(page), (await stored()).consent]).toEqual([true, [AGAIN], "given"]);
  });

  it("says with a yes that an earlier no could still arrive, and nothing of it in two places", async () => {
    const page = await open(newTerms);
    Object.assign(server, { onSend: offline, onRead: offline });
    await twice(page);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await agree(page, WORDS.outdated.title);
    expect([said(page), button(page, NOT_NOW) !== undefined]).toEqual([[`${WORDS.outdated.done} ${MAY_ARRIVE}`], true]);
  });

  it("goes on saying so for a minute, through more answers, and then looks what is stored", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const page = await open(newTerms), wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      let arrive!: () => Promise<Response>;
      server.onSend = async (reply) => { arrive = reply; throw new TypeError("offline"); };
      await agree(page, WORDS.outdated.title);
      server.onSend = passOn;
      await twice(page);
      await agree(page);
      expect(said(page)).toEqual([WORDS.withdrawn.done]);
      server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
      await twice(page);
      expect([said(page).at(-1), button(page, KEEP)?.textContent]).toEqual([`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`, KEEP]);
      server.onSend = passOn;
      await press(page, YES);
      expect(said(page)).toEqual([`You took back your agreement. ${MAY_ARRIVE}`]);
      await act(async () => { await arrive(); });
      await wait(59_000);
      expect(button(page, OPENER)).toBeUndefined();
      await wait(1_000);
      expect([said(page), button(page, OPENER)?.textContent]).toEqual([[WORDS.withdrawn.done], OPENER]);
      // Nothing is on its way any more, so the next no is as good as it says.
      await twice(page);
      expect(said(page)).toEqual([TOOK_BACK]);
      server.account = null;
      await backToTab();
      expect(said(page)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it.each(["no", "yes"])("says it plainly once the minute is over and nothing came, without taking the focus: %s", async (answer) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const page = await open(newTerms), minute = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      const saysNo = () => twice(page), saysYes = () => agree(page, WORDS.outdated.title), [first, second] = answer === "no" ? [saysYes, saysNo] : [saysNo, saysYes];
      server.onSend = offline;
      await first();
      server.onSend = passOn;
      await second();
      expect(said(page)[0]).toContain(MAY_ARRIVE);
      const at = answer === "no" ? level(page, "members") : document.body;
      if (answer === "no") at.focus(); else dropFocus();
      // The one read after the minute fails, so the page looks again when the connection is back.
      server.onRead = offline;
      await minute();
      expect(said(page)[0]).toContain(MAY_ARRIVE);
      server.onRead = passOn;
      await act(async () => { window.dispatchEvent(new Event("online")); });
      expect([said(page), document.activeElement]).toEqual([[answer === "no" ? TOOK_BACK : WORDS.outdated.done], at]);
    } finally { vi.useRealTimers(); }
  });

  it.each([["the minute is over", TOOK_BACK], ["another one was sent since", `You took back your agreement. ${MAY_ARRIVE}`]])("knows with a read whether the yes before a no can still arrive: %s", async (what, line) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const page = await open(newTerms), slow = later(), isOver = what === "the minute is over";
      Object.assign(server, { onSend: offline, onRead: offline });
      if (!isOver) await twice(page);
      await agree(page, WORDS.outdated.title);
      if (isOver) { server.onSend = losesAnswers; await twice(page); }
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      if (!isOver) { server.onSend = async (reply) => { await slow.wait; return reply(); }; await press(page, YES); }
      server.onRead = passOn;
      await backToTab();
      await slow.release();
      expect(said(page)).toEqual([line]);
    } finally { vi.useRealTimers(); }
  });

  it("doesn't bring that line back, not even for a moment, when the other answer came within the minute", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const page = await open(newTerms);
      let arrive!: () => Promise<Response>, lines: string[] = [];
      server.onSend = async (reply) => { arrive = reply; throw new TypeError("offline"); };
      await twice(page);
      server.onSend = passOn;
      await agree(page, WORDS.outdated.title);
      await arrive();
      await backToTab();
      expect(said(page)).toEqual([]);
      const seen = new MutationObserver((changes) => { lines = [...lines, ...changes.flatMap(({ addedNodes }) => [...addedNodes]).map((node) => node.textContent ?? "")]; });
      seen.observe(page, { childList: true, subtree: true, characterData: true });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      seen.disconnect();
      expect([said(page), lines.filter((line) => line.includes(WORDS.outdated.done))]).toEqual([[], []]);
    } finally { vi.useRealTimers(); }
  });

  it("doesn't bring that line back when something else was said since", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const page = await open(newTerms);
      server.onSend = offline;
      await twice(page);
      server.onSend = passOn;
      await agree(page, WORDS.outdated.title);
      await type(page, "Ada of the Cellar");
      await send(page);
      const since = said(page);
      expect(since.join()).not.toContain(MAY_ARRIVE);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(said(page)).toEqual(since);
    } finally { vi.useRealTimers(); }
  });

  it("says of a refused no that the one before it can still arrive, also after a yes", async () => {
    const page = await open(newTerms);
    Object.assign(server, { onSend: offline, onRead: offline });
    await twice(page);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await agree(page, WORDS.outdated.title);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await press(page, YES);
    expect([said(page).at(-1), button(page, KEEP)]).toEqual([`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`, undefined]);
  });

  it("stops asking about an age that is confirmed meanwhile", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age"));
    server.onSend = offline;
    await confirmAge(page);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await twice(page);
    expect(said(page)).toContain(`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`);
    server.onSend = passOn;
    await confirmAge(page);
    expect(said(page)).toEqual([WORDS.age.done, PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message]);
  });

  it.each(["no", "yes"])("asks afresh when the answer was found and is undone elsewhere after that, and one press is enough: %s", async (answer) => {
    const page = await open(answer === "yes" ? newTerms : undefined), send = () => answer === "yes" ? agree(page, WORDS.outdated.title) : twice(page);
    server.onSend = losesAnswers;
    await send();
    server.onSend = passOn;
    expect(said(page)).toEqual([answer === "yes" ? WORDS.outdated.done : TOOK_BACK]);
    await elsewhere(answer === "yes" ? no : yes);
    await backToTab();
    expect(said(page)).toEqual(answer === "yes" ? [] : [WORDS.withdrawn.done]);
    await (answer === "yes" ? agree(page) : twice(page));
    expect([(await stored()).consent, said(page)]).toEqual(answer === "yes" ? ["given", [WORDS.withdrawn.done]] : ["withdrawn", [TOOK_BACK]]);
  });

  it("asks afresh for an age that was found and is asked for again after that", async () => {
    const outdated = () => server.world.outdate(server.account!, "age"), page = await open(outdated);
    server.onSend = losesAnswers;
    await confirmAge(page);
    server.onSend = passOn;
    expect(said(page)).toEqual([WORDS.age.done]);
    await outdated();
    await backToTab();
    await confirmAge(page);
    expect([(await stored()).ageConfirmed, said(page)]).toEqual([true, [WORDS.age.done]]);
  });

  it("counts the reply about an age only for the profile it was sent for", async () => {
    const page = await open(() => server.world.outdate(server.account!, "age")), slow = later();
    server.onSend = async (reply) => { const sent = await reply(); await slow.wait; return sent; };
    await confirmAge(page);
    await startOver();
    await server.world.outdate(server.account!, "age");
    await backToTab();
    server.onRead = offline;
    await slow.release();
    expect([visible(page).includes("@ada_two"), visible(page).includes(WORDS.age.line)]).toEqual([true, true]);
  });

  it("keeps a no open that is sent when the yes before it turns out to be saved", async () => {
    const page = await open(newTerms), slow = later();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await agree(page, WORDS.outdated.title);
    server.onSend = async () => { await slow.wait; throw new TypeError("offline"); };
    await twice(page);
    server.onRead = passOn;
    await backToTab();
    // The no has no reply yet, and then none at all, so nobody can promise that the agreement stands.
    expect(said(page)).toEqual([WORDS.outdated.done]);
    await slow.release();
    expect([said(page).at(-1), button(page, NOT_NOW)?.textContent, button(page, KEEP)]).toEqual([NO_ANSWER, NOT_NOW, undefined]);
    server.account = null;
    await backToTab();
    expect(said(page)).toEqual([ENDED.text]);
  });

  it("doesn't wait for a yes that got its reply", async () => {
    const page = await open(newTerms);
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await agree(page, WORDS.outdated.title);
    server.onSend = passOn;
    await agree(page, WORDS.outdated.title);
    expect(said(page)).toEqual([REPEATED]);
    await twice(page);
    expect(said(page)).toEqual([TOOK_BACK]);
    Object.assign(server, { account: null, onRead: passOn });
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("still waits for the first yes when a no and another yes came after it", async () => {
    const page = await open(newTerms);
    Object.assign(server, { onSend: offline, onRead: offline });
    await agree(page, WORDS.outdated.title);
    await twice(page);
    server.onSend = passOn;
    await agree(page, WORDS.outdated.title);
    expect(said(page)).toContain(`${WORDS.outdated.done} ${MAY_ARRIVE}`);
    await press(page, YES);
    expect(said(page)).toEqual([`You took back your agreement. ${MAY_ARRIVE}`]);
  });

  it("starts afresh with a profile that they made since", async () => {
    const page = await open(newTerms);
    server.onSend = offline;
    await agree(page, WORDS.outdated.title);
    server.onSend = passOn;
    await twice(page);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await agree(page);
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`]);
    server.onSend = passOn;
    await startOver();
    await backToTab();
    expect(said(page)).toEqual([CLOSED]);
    await agree(page);
    expect(said(page)).toEqual([WORDS.withdrawn.done]);
    await twice(page);
    expect(said(page)).toEqual([TOOK_BACK]);
  });

  it("waits no longer once the profile is closed elsewhere", async () => {
    const page = await open(newTerms);
    server.onSend = offline;
    await agree(page, WORDS.outdated.title);
    server.onSend = passOn;
    await twice(page);
    await elsewhere({ kind: "delete_account", currentPassword: "an invented password" });
    await backToTab();
    expect([visible(page).includes("You don't have a profile"), said(page)]).toEqual([true, [CLOSED]]);
    server.account = null;
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it.each(["after a minute", "at once"])("says what may still have been saved for a minute, and for as long as nobody is signed in: they leave %s", async (when) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const page = await open(newTerms);
      server.onSend = offline;
      await agree(page, WORDS.outdated.title);
      server.onSend = passOn;
      await twice(page);
      const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      if (when === "after a minute") await minute();
      server.account = null;
      await backToTab();
      await minute();
      expect(said(page)).toEqual(when === "at once" ? [ENDED.text] : []);
    } finally { vi.useRealTimers(); }
  });

  it("forgets a refused no, and not the yes before it, once a read says what is stored", async () => {
    const page = await open(newTerms);
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await agree(page, WORDS.outdated.title);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await twice(page);
    expect(said(page)).toEqual([`${PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message} ${UNKNOWN}`]);
    server.onRead = passOn;
    await backToTab();
    expect(said(page)[0]).toBe(WORDS.outdated.done);
    server.account = null;
    await backToTab();
    expect(said(page)).toEqual([]);
  });
});

describe("when the answer is missing or refused", () => {
  it("gives the question the focus back, and leaves it alone when the person went on", async () => {
    const page = await open();
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    for (const went of [false, true]) {
      const slow = later();
      server.onSend = async () => { await slow.wait; return refusal("PEOPLE_TOO_MANY_ATTEMPTS"); };
      if (button(page, OPENER)) await press(page, OPENER);
      await press(page, YES);
      act(() => { if (went) level(page, "members").focus(); else dropFocus(); });
      await slow.release();
      expect(document.activeElement).toBe(went ? level(page, "members") : button(page, YES).closest("[role=group]"));
    }
  });

  it.each(["refused", "without a reply"])("says nothing of it about a profile that they made since: %s", async (how) => {
    const page = await open();
    Object.assign(server, how === "refused" ? { onSend: async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS") } : { onSend: offline, onRead: offline });
    await twice(page);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await startOver();
    await backToTab();
    expect([visible(page).includes("@ada_two"), said(page)]).toEqual([true, [CLOSED]]);
    await elsewhere(yes);
    await backToTab();
    expect([said(page).filter((one) => one !== WORDS.withdrawn.done), button(page, OPENER).disabled]).toEqual([[], false]);
  });

  it("starts without the words of last time after signing out and in again", async () => {
    const page = await open(), { account } = server;
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await twice(page);
    server.account = null;
    await sessionChanged();
    server.account = account;
    await sessionChanged();
    expect([visible(page).includes("@ada"), said(page)]).toEqual([true, []]);
  });

  it("counts only the reply to the last answer once the sign-in was gone in between", async () => {
    const page = await open(), { account } = server;
    const first = later(), second = later();
    server.onSend = async (reply) => { const sent = await reply(); await first.wait; return sent; };
    await twice(page);
    await elsewhere(yes);
    // The sign-in ended for a moment, without another person in between.
    server.account = null;
    await backToTab();
    server.account = account;
    await backToTab();
    server.onSend = async (reply) => { await second.wait; return reply(); };
    await twice(page);
    await first.release();
    expect([button(page, "Saving…").disabled, (await stored()).consent]).toEqual([true, "given"]);
    await second.release();
    expect([said(page), (await stored()).consent]).toEqual([[TOOK_BACK], "withdrawn"]);
  });

  it("says that it doesn't know, and finds out by itself once it can read", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    expect(alertOf(page)).toBe(NO_ANSWER);
    server.onRead = passOn;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([said(page), button(page, YES)]).toEqual([[TOOK_BACK], undefined]);
  });

  it("does it once when it is sent again", async () => {
    const page = await open();
    server.onSend = offline;
    await twice(page);
    await press(page, YES);
    expect([said(page), (await stored()).consent]).toEqual([[NO_ANSWER], "given"]);
    server.onSend = passOn;
    await press(page, YES);
    const [first, second] = server.sent as { operationKey: string }[];
    expect([second.operationKey === first.operationKey, said(page), (await stored()).consent]).toEqual([true, [TOOK_BACK], "withdrawn"]);
  });

  it("never takes the first answer for what is stored now, when the person agreed again on another device", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    await elsewhere(yes);
    server.onSend = passOn;
    await press(page, YES);
    // The page can't be read yet, so it says no more than it knows.
    expect(said(page)).toEqual([REPEATED]);
    server.onRead = passOn;
    await backToTab();
    expect([said(page), (await stored()).consent]).toEqual([[AGAIN], "given"]);
    await press(page, YES);
    expect([said(page), (await stored()).consent]).toEqual([[TOOK_BACK], "withdrawn"]);
  });

  it("says that it is taken back when the first answer comes again and nothing changed since", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    Object.assign(server, { onSend: passOn, onRead: passOn });
    await press(page, YES);
    expect(said(page)).toEqual([TOOK_BACK]);
  });

  it("gives the server's reason, and what it still doesn't know of the time before", async () => {
    const page = await open();
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await twice(page);
    const why = PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message;
    expect(said(page)).toEqual([why]);
    Object.assign(server, { onSend: offline, onRead: offline });
    await press(page, YES);
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await press(page, YES);
    expect(said(page)).toEqual([`${why} ${UNKNOWN}`]);
  });

  it("keeps its words, and promises nothing, for as long as nobody knows whether the agreement stands", async () => {
    const page = await open();
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await twice(page);
    // Refused, so it stands, and the words go with the question.
    await press(page, KEEP);
    expect(said(page)).toEqual([]);
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    await press(page, NOT_NOW);
    expect([said(page), button(page, YES)]).toEqual([[NO_ANSWER], undefined]);
    server.onSend = passOn;
    await twice(page);
    await press(page, NOT_NOW);
    expect([said(page), document.activeElement]).toEqual([[REPEATED], button(page, OPENER)]);
    await elsewhere(yes);
    server.onRead = passOn;
    await backToTab();
    expect(said(page)).toEqual([AGAIN]);
    await press(page, OPENER);
    await press(page, KEEP);
    expect(said(page)).toEqual([]);
  });

  it("never passes on that nothing was saved while an earlier one may have been", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    const message = "Terroir can't answer right now, so nothing was saved. Try again in a moment.";
    server.onSend = async () => Response.json({ code: "PEOPLE_UNAVAILABLE", message }, { status: 503 });
    await press(page, YES);
    expect([said(page), (await stored()).consent]).toEqual([[`${message} ${UNKNOWN}`], "withdrawn"]);
  });

  it("claims nothing when the page was read after it was sent, because the person may have agreed again since", async () => {
    const page = await open();
    const slow = later();
    server.onSend = async (reply) => { const sent = await reply(); await slow.wait; return sent; };
    await twice(page);
    await elsewhere(yes);
    await backToTab();
    server.onRead = offline;
    await slow.release();
    expect([said(page), (await stored()).consent]).toEqual([[REPEATED], "given"]);
  });

  it("still doesn't know what became of the last one when only the first is known to be saved", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    await elsewhere(yes);
    server.onSend = passOn;
    await press(page, YES);
    server.onSend = offline;
    await press(page, YES);
    server.onRead = passOn;
    await backToTab();
    expect([button(page, NOT_NOW)?.textContent, button(page, KEEP), said(page)]).toEqual([NOT_NOW, undefined, [NO_ANSWER]]);
  });

  it("says no more than it knows when the page was read while the first answer came again", async () => {
    const page = await open();
    Object.assign(server, { onSend: losesAnswers, onRead: offline });
    await twice(page);
    await elsewhere(yes);
    const slow = later();
    Object.assign(server, { onSend: async (reply: () => Promise<Response>) => { const sent = await reply(); await slow.wait; return sent; }, onRead: passOn });
    await press(page, YES);
    await backToTab();
    server.onRead = offline;
    await slow.release();
    expect(said(page)).toEqual([REPEATED]);
  });

  it.each(["refused", "lost, then refused", "answered with the first answer again"])("tells whoever finds the page signed out only about what is still open: %s", async (how) => {
    const page = await open();
    const busy = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    Object.assign(server, how === "refused" ? { onSend: busy } : { onSend: losesAnswers, onRead: offline });
    await twice(page);
    if (how !== "refused") {
      await elsewhere(yes);
      server.onSend = how === "lost, then refused" ? busy : passOn;
      await press(page, YES);
    }
    // A read that says it stands: that settles only what the server has answered.
    if (how === "answered with the first answer again") { server.onRead = passOn; await backToTab(); }
    Object.assign(server, { account: null, onRead: passOn });
    await backToTab();
    expect([visible(page).includes("You're signed out"), said(page)]).toEqual([true, how === "lost, then refused" ? [ENDED.text] : []]);
  });

  it("folds up with what was typed when that is cleared, and leaves the focus where it is", async () => {
    const page = await open();
    await type(page, "Typed and not saved");
    await press(page, OPENER);
    server.onRead = offline;
    await backToTab();
    await press(page, "Clear what I typed");
    const focused = document.activeElement;
    server.onRead = passOn;
    await backToTab();
    expect([button(page, YES), button(page, OPENER).textContent, focused === button(page, OPENER)]).toEqual([undefined, OPENER, false]);
  });

  it("goes when it was taken back on another device, without taking the focus", async () => {
    const page = await open();
    await press(page, OPENER);
    act(() => level(page, "members").focus());
    await elsewhere(no);
    await backToTab();
    expect([button(page, YES), said(page), document.activeElement]).toEqual([undefined, [], level(page, "members")]);
    // The line about it goes when the agreement is given again elsewhere.
    await agree(page);
    await twice(page);
    expect(said(page)).toEqual([TOOK_BACK]);
    await elsewhere(yes);
    await backToTab();
    expect([said(page), button(page, OPENER).textContent]).toEqual([[WORDS.withdrawn.done], OPENER]);
  });

  it("says nothing of it to whoever is signed in next, and doesn't touch their agreement", async () => {
    const page = await open();
    await press(page, OPENER);
    server.account = await member("bea", "Bea Example");
    await press(page, YES);
    expect([visible(page).includes("@bea"), said(page), (await stored()).consent, button(page, YES)]).toEqual([true, [PEOPLE_REFUSALS.ACCOUNT_CHANGED.message], "given", undefined]);
  });

  it("tells whoever is signed in next also when the same question is open for them", async () => {
    const page = await open(newTerms);
    await agree(page, WORDS.outdated.title);
    expect(said(page)).toEqual([WORDS.outdated.done]);
    server.account = await member("bea", "Bea Example");
    await newTerms();
    await twice(page);
    expect([visible(page).includes("@bea"), said(page)]).toEqual([true, [PEOPLE_REFUSALS.ACCOUNT_CHANGED.message]]);
  });
});
