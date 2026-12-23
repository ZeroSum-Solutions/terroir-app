import { createHash, randomUUID } from "node:crypto";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countFormKey, countLotTargetKey, freshCountForm, readCountForm, retireCountSession, saveCountForm } from "@/domains/custody/count-form";
import { countPlanKey, readCountPlan } from "@/domains/custody/count-plan-recovery";
import { canonicalCountSessionPayload } from "@/domains/custody/count-session";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { freezePhysicalRequest, readPhysicalJournal, retainPhysicalOutcome } from "@/domains/custody/physical-recovery";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { CountClient } from "./count-client";
import { countOutsideKey } from "./count-outside";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const user = id(90), OPEN = id(15), RACK = id(31), LOT = id(30), OUTSIDE = id(33);
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
/** One open bottle and four sealed ones to count, and a delivery of the same wine at the same place, not set up, that a count leaves outside. */
const stock = (outside: number, postingVersion?: number): StockWorkspace => ({ actorUserId: user, scope, context: { businessName: "Business A", venueName: "Venue A" }, unlistedBottles: 0,
  bottles: [{ bottle, custodyLocationId: OPEN, locationLabel: "Bin A5", identity }],
  lots: [[LOT, 4, 4], [OUTSIDE, outside, 0]].map(([lotId, packageCount, materializedCount]) => ({ lotId: lotId as string, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: RACK, locationLabel: "Rack",
    packageCount: packageCount as number, packageVolumeMl: 750, materializedCount: materializedCount as number, identity,
    ...(lotId === LOT && postingVersion !== undefined ? { postingVersion } : {}) })) });
type Answer = "ok" | "lost" | "stale";
let now: StockWorkspace | null, sent: PhysicalRequest[], sessions: number, answers: Answer[], held: Promise<void> | null;
const counts = () => sent.filter(request => request.action === "count");
const roots: Root[] = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); now = stock(2); sent = []; sessions = 0; answers = []; held = null;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return now ? Response.json(now) : new Response("{}", { status: 503 });
    const request = physicalRequestSchema.parse(JSON.parse(String(init.body))); sent.push(request);
    const envelope = { actorUserId: user, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request) };
    if (request.action === "begin_count" && request.command.version === 2) {
      const { bottleIds, lotLocations } = request.command;
      return Response.json({ ...envelope, receipt: { version: 2, kind: "count_session", operationKey: request.operationKey, sessionId: id(50 + sessions++), scope, replayed: false, cutoff: "2026-12-20T10:00:00Z", selector: request.command,
        bottles: bottleIds.map(() => bottle), lots: lotLocations.map(pair => ({ ...pair, packageCount: 4, postingVersion: 2 })),
        display: { bottles: bottleIds.map(bottleId => ({ bottleId, locationLabel: "Bin A5", wineName: "Wine" })), lots: lotLocations.map(pair => ({ ...pair, locationLabel: "Rack", wineName: "Wine" })) } } });
    }
    if (request.action !== "count") throw new Error("fixture");
    if (held) await held;
    const answer = answers.shift() ?? "ok";
    if (answer === "lost") throw new Error("lost");
    if (answer === "stale") return Response.json({ code: "PHYSICAL_COUNT_STALE_CUTOFF" }, { status: 409 });
    return Response.json({ ...envelope, receipt: { version: 2, kind: "physical_count", ...scope, sessionId: request.command.sessionId, operationKey: request.operationKey, canonicalPayload: canonicalCountSessionPayload(request.command), replayed: false,
      entries: request.command.entries.map((entry, i) => ({ entryOrdinal: i, eventId: id(60 + i), postState: { ...bottle, remainingMl: entry.targetRemainingMl, stateVersion: entry.expectedVersion + 1 } })),
      sealedEntries: request.command.sealedEntries.map((entry, i) => ({ entryOrdinal: i, eventId: id(70 + i), lotId: entry.lotId, custodyLocationId: entry.custodyLocationId, packageCount: entry.targetPackages,
        postingVersion: entry.expectedPostingVersion + (entry.targetPackages === entry.expectedPackages ? 0 : 1) })) } });
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

/** One browser tab. Tabs share this device's storage. */
async function tab() {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  const find = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text);
  return { container, find, said: () => container.textContent ?? "",
    async press(text: string) { const found = find(text); if (!found) throw new Error(`Missing button ${text}`); expect(found.disabled, text).toBe(false); await act(async () => found.click()); },
    async type(label: string, value: string) {
      const input = container.querySelector<HTMLInputElement>(`input[inputmode="numeric"][aria-label^="${label}"]`)!;
      await act(async () => { input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    },
    /** What the card with the send button says. */
    asked: () => container.querySelector('[aria-label="Last entry"] [role="status"]')?.textContent ?? "",
    async show(view: string) {
      const select = [...container.querySelectorAll("select")].find(item => [...item.options].some(option => option.text === view))!;
      await act(async () => { select.value = [...select.options].find(option => option.text === view)!.value; select.dispatchEvent(new Event("change", { bubbles: true })); });
    },
    async tick() { for (const input of container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")) if (!input.checked) await act(async () => input.click()); },
    async start(lines = 2) { await act(async () => container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!.click()); await this.press(`Start counting (${lines} lines)`); },
    async close() { await act(async () => root.unmount()); roots.splice(roots.indexOf(root), 1); container.remove(); } };
}
const SEALED = "Sealed bottles counted", AGAIN = "Check and send again", RECORDED = "Count recorded. Stock was updated";
/** This device, with a rule for what it refuses to write or remove. */
function device(refuse: (key: string, writing: boolean) => Error | null) {
  const backing = window.localStorage, ask = (key: string, writing: boolean) => { const error = refuse(key, writing); if (error) throw error; };
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: backing.getItem.bind(backing), get length() { return backing.length; }, key: backing.key.bind(backing),
    removeItem: (key: string) => { ask(key, false); backing.removeItem(key); }, setItem: (key: string, value: string) => { ask(key, true); backing.setItem(key, value); } } as unknown as Storage);
  return backing;
}
const journal = () => { const read = readPhysicalJournal(localStorage, user, scope, "count"); if (!read.ok) throw new Error("journal"); return read.journal; };
const plan = () => readCountPlan(localStorage, user, scope).plan!;

describe("sending an unanswered count again", () => {
  async function unanswered() { const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.tick(); answers = ["lost"]; await page.press("Record count"); expect(counts()).toHaveLength(1); return page; }
  it("sends the same count at once while the bottles outside it are as they were", async () => {
    const page = await unanswered(); await page.press(AGAIN);
    expect(counts()).toHaveLength(2); expect(counts()[1]).toEqual(counts()[0]); expect(page.said()).toContain(RECORDED);
  });
  it("sends nothing at first when they changed, says so, and sends the same count only when asked again", async () => {
    const page = await unanswered(); now = stock(1); await page.press(AGAIN);
    expect(counts()).toHaveLength(1); expect(page.asked()).toContain("Bottles outside this count changed for Producer Wine · 2021 · 750 ml at Rack after you entered the number");
    expect(page.asked()).toContain("the count may already be recorded");
    expect(page.container.querySelector("[data-count-outside-changed]")?.textContent).toContain("held 2 sealed bottles then and hold 1 now.");
    now = stock(0); await page.press(AGAIN); expect(counts()).toHaveLength(1);
    await page.press(AGAIN); expect(counts()).toHaveLength(2); expect(counts()[1]).toEqual(counts()[0]); expect(page.said()).toContain(RECORDED);
  });
  it("asks again before every send, also when the send that was agreed to lost its answer too", async () => {
    const page = await unanswered(); now = stock(1); answers = ["lost"]; await page.press(AGAIN); await page.press(AGAIN); expect(counts()).toHaveLength(2); expect(journal()?.status).toBe("uncertain");
    await page.press(AGAIN); expect(counts()).toHaveLength(2); expect(page.asked()).toContain("Bottles outside this count changed");
    await page.press(AGAIN); expect(counts()).toHaveLength(3); expect(page.said()).toContain(RECORDED);
  });
  it("says so when stock shows the count isn’t recorded, and still sends it only when asked again", async () => {
    now = stock(2, 2); const page = await unanswered(); now = stock(1, 2); await page.press(AGAIN);
    expect(counts()).toHaveLength(1); expect(page.asked()).toContain("stock shows this count hasn’t been recorded so far"); expect(page.asked()).not.toContain("may already be recorded");
    expect(journal()?.status).toBe("uncertain"); await page.press(AGAIN); expect(counts()).toHaveLength(2);
  });
  it("asks at once when what was counted has moved on, because the count can’t be applied any more", async () => {
    now = stock(2, 2); const page = await unanswered(); now = stock(1, 3); answers = ["stale"]; await page.press(AGAIN);
    expect(counts()).toHaveLength(2); expect(counts()[1]).toEqual(counts()[0]); expect(journal()?.status).toBe("stale"); expect(page.said()).not.toContain(RECORDED);
  });
  it("sends nothing while stock can’t be read, however often it is asked, and keeps the request", async () => {
    const page = await unanswered(); now = null;
    for (let press = 0; press < 3; press++) { await page.press(AGAIN); expect(page.asked()).toContain("Stock couldn’t be checked, so nothing was sent"); }
    expect(counts()).toHaveLength(1); expect(journal()?.status).toBe("uncertain");
    now = stock(2); await page.press(AGAIN); expect(counts()).toHaveLength(2); expect(page.said()).toContain(RECORDED);
  });
  it("warns after a reload as well", async () => {
    const page = await unanswered(); await page.close(); now = stock(1); const back = await tab();
    expect(back.container.querySelector("[data-count-outside-changed]")).not.toBeNull(); await back.press(AGAIN); expect(counts()).toHaveLength(1);
  });
  it("can’t tell whether they changed when nothing says what the number was entered against", async () => {
    const page = await unanswered(); await page.close(); localStorage.removeItem(countOutsideKey(readCountForm(localStorage, user, scope)!)); now = stock(1); const back = await tab();
    await back.press(AGAIN); expect(counts()).toHaveLength(1); expect(back.asked()).toContain("can’t tell whether bottles outside this count changed");
    await back.press(AGAIN); expect(counts()).toHaveLength(2); expect(counts()[1]).toEqual(counts()[0]);
  });
  it("can’t tell either when stock no longer lists what was counted", async () => {
    now = stock(0); const page = await unanswered(); now = { ...stock(0), lots: [] }; await page.press(AGAIN);
    expect(counts()).toHaveLength(1); expect(page.asked()).toContain("can’t tell whether bottles outside this count changed");
  });
  it("doesn’t compare brought-back numbers with what newer ones were entered against", async () => {
    const page = await unanswered(), form = readCountForm(localStorage, user, scope)!; await page.close();
    // A tab of an earlier version typed another number after the count went out, when two bottles more stood outside it.
    saveCountForm(localStorage, { ...form, sealedTargets: Object.fromEntries(Object.keys(form.sealedTargets).map(key => [key, "4"])) });
    localStorage.setItem(countOutsideKey(form), localStorage.getItem(countOutsideKey(form))!.replaceAll(":2}", ":4}")); now = stock(4);
    const back = await tab(); await back.press("Bring back the sent numbers to check"); expect(back.container.querySelector<HTMLInputElement>(`input[aria-label^="${SEALED}"]`)?.value).toBe("3");
    await back.tick(); await back.press(AGAIN); expect(counts()).toHaveLength(1); expect(back.asked()).toContain("can’t tell whether bottles outside this count changed");
  });
});

describe("a tick that nothing says what it rests on", () => {
  it("is asked for once more before the first send", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.tick(); await page.close();
    localStorage.removeItem(countOutsideKey(readCountForm(localStorage, user, scope)!)); now = stock(1); const back = await tab();
    expect(back.find("Record count")?.disabled).toBe(true); expect([...back.container.querySelectorAll<HTMLInputElement>("input[data-count-review-key]")].map(input => input.checked)).toEqual([true, false]);
    await back.tick(); await back.press("Record count"); expect(counts()).toHaveLength(1); expect(back.said()).toContain(RECORDED);
  });
});

describe("two tabs with one count", () => {
  it("doesn’t save a number again over a count the other tab has sent", async () => {
    const first = await tab(); await first.start(); await first.type(SEALED, "3"); await first.tick(); const second = await tab(), key = countFormKey(user, scope), sentForm = localStorage.getItem(key);
    let refuse = true; device((name, writing) => refuse && writing && name === key ? new Error("refused") : null);
    await second.type(SEALED, "2"); expect(second.said()).toContain("couldn’t save that number"); refuse = false;
    answers = ["lost"]; await first.press("Record count"); expect(journal()?.status).toBe("uncertain");
    await second.press("Try saving again"); expect(second.said()).toContain("This count was sent or changed in another tab"); expect(second.said()).not.toContain("Saved. You can keep counting."); expect(localStorage.getItem(key)).toBe(sentForm);
  });
  it("doesn’t let one tab discard a count the other is sending", async () => {
    const first = await tab(); await first.start(); await first.tick(); const second = await tab();
    let release!: () => void; held = new Promise(resolve => { release = resolve; });
    await first.press("Record count"); expect(counts()).toHaveLength(1);
    await second.press("Discard this count and start over");
    expect(second.said()).toContain("This count was sent or changed in another tab"); expect(readCountForm(localStorage, user, scope)).not.toBeNull(); expect(plan().slices[0].status).toBe("active");
    await act(async () => release()); expect(first.said()).toContain(RECORDED); expect(journal()?.status).toBe("confirmed");
  });
  it.each(["looked at the shelf again", "sent the count"])("writes nothing from a stock check that ends after the other tab has %s", async what => {
    const first = await tab(); await first.start(); await first.type(SEALED, "3"); await first.tick(); const second = what === "sent the count" ? await tab() : null;
    let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; }), answer = fetch, late = stock(4);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { vi.stubGlobal("fetch", answer); void url; void init; await hold; return Response.json(late); });
    await first.press("Record count"); expect(first.said()).toContain("Checking stock before recording");
    if (second) { answers = ["lost"]; await second.press("Record count"); expect(counts()).toHaveLength(1); }
    else { now = stock(1); const other = await tab(); await other.tick(); }
    const key = countOutsideKey(readCountForm(localStorage, user, scope)!), before = localStorage.getItem(key), sentBefore = counts().length; expect(before).toContain(second ? ":2}" : ":1}");
    await act(async () => release());
    expect(localStorage.getItem(key)).toBe(before); expect(counts()).toHaveLength(sentBefore);
    expect(first.said()).toContain(second ? "This count was sent or changed in another tab" : "Something changed while stock was being checked, so nothing was sent");
  });
  it("takes no number and no tick for a count the other tab has sent", async () => {
    const first = await tab(); await first.start(); const second = await tab(), third = await tab(); await first.tick(); answers = ["lost"]; await first.press("Record count");
    const form = localStorage.getItem(countFormKey(user, scope));
    await second.type(SEALED, "1"); expect(second.said()).toContain("This count was sent or changed in another tab"); expect(localStorage.getItem(countFormKey(user, scope))).toBe(form);
    await act(async () => third.container.querySelector<HTMLInputElement>("input[data-count-review-key]")!.click()); expect(third.said()).toContain("This count was sent or changed in another tab");
  });
  it("counts a part as done when its count was recorded, also when the numbers on screen are newer ones", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.tick(); const form = readCountForm(localStorage, user, scope)!; await page.press("Record count"); await page.close();
    saveCountForm(localStorage, { ...form, sealedTargets: Object.fromEntries(Object.keys(form.sealedTargets).map(key => [key, "1"])) });
    const back = await tab(); expect(back.said()).not.toContain(RECORDED); await back.press("Discard this count and start over");
    expect(plan().slices[0].status).toBe("complete"); expect(back.said()).toContain("That count was recorded with the numbers that were sent"); expect(back.said()).toContain("weren’t recorded and are cleared");
  });
  it("finds out what became of a sent count whose numbers are gone, from the request itself", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.tick(); answers = ["lost"]; await page.press("Record count"); await page.close();
    localStorage.removeItem(countFormKey(user, scope)); const back = await tab();
    expect(back.container.querySelector('[aria-label="Sent count"]')?.textContent).toContain("3 bottles (expected 4)");
    await back.press(AGAIN); expect(counts()).toHaveLength(1); expect(back.asked()).toContain("can’t tell whether bottles outside this count changed");
    await back.press(AGAIN); expect(counts()).toHaveLength(2); expect(counts()[1]).toEqual(counts()[0]);
    expect(journal()?.status).toBe("confirmed"); expect(plan().slices[0].status).toBe("complete"); expect(back.container.querySelector('[aria-label="Sent count"]')).toBeNull();
    expect(back.said()).not.toContain("in progress"); expect(back.said()).toContain("Every part of this count is done or set aside."); await back.press("Plan a new count from current stock"); expect(back.said()).toContain("ready to start");
  });
  it("shows the part as done when the page opens on a recorded count whose numbers are gone", async () => {
    const page = await tab(); await page.start(); await page.tick(); const key = countPlanKey(user, scope), active = localStorage.getItem(key)!; await page.press("Record count"); await page.press("Start another count"); await page.close();
    localStorage.setItem(key, active); expect(plan().slices[0].status).toBe("active"); expect(journal()?.status).toBe("confirmed"); const back = await tab();
    expect(plan().slices[0].status).toBe("complete"); expect(back.said()).not.toContain("in progress"); expect(back.said()).toContain("Every part of this count is done or set aside."); await back.press("Plan a new count from current stock"); expect(back.said()).toContain("ready to start");
  });
});

describe("a full device", () => {
  const form = countFormKey(user, scope), archive = `${countPlanKey(user, scope)}:archive:${id(1)}`;
  const SAVES: Record<string, (key: string, value: string) => boolean> = {
    start: (key, value) => key.startsWith("terroir:physical:") && value.includes('"uncertain"'), answer: (key, value) => key.startsWith("terroir:physical:") && value.includes('"confirmed"'), "new count": key => key === form,
    number: (key, value) => key === form && value.includes('"3"'), tick: (key, value) => key.includes("count-reviewed") && value.includes('"3"'), "outside amount": key => key.includes("count-outside") };
  /** Refuses one kind of save for lack of room while `full` says so. */
  function refuse(what: string, full: () => boolean) {
    const backing = window.localStorage;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: backing.getItem.bind(backing), get length() { return backing.length; }, key: backing.key.bind(backing), removeItem: backing.removeItem.bind(backing),
      setItem: (key: string, value: string) => { if (SAVES[what](key, value) && full()) throw new DOMException("full", "QuotaExceededError"); backing.setItem(key, value); } } as unknown as Storage);
  }
  it.each(Object.keys(SAVES))("lets a finished plan go to save the %s", async what => {
    localStorage.setItem(archive, "finished"); const page = await tab(); refuse(what, () => localStorage.getItem(archive) !== null);
    await page.start(); await page.type(SEALED, "3"); await page.tick(); await page.press("Record count");
    expect(counts()).toHaveLength(1); expect(page.said()).toContain(RECORDED); expect(localStorage.getItem(archive)).toBeNull();
  });
  it("says there is no room when a start can’t be saved, and sends nothing", async () => {
    const page = await tab(); let full = true; refuse("start", () => full); await page.start();
    expect(sent).toEqual([]); expect(page.said()).toContain("no room left to save what you’re sending, so nothing was sent"); expect(page.said()).not.toContain("changed in another tab"); await page.close();
    full = false; const back = await tab(); await back.press("Start counting (2 lines)"); expect(sent).toHaveLength(1); expect(back.said()).toContain("Counting now");
  });
  it("says there is no room for an answer, and gets it by sending the same start again", async () => {
    const page = await tab(); let full = true; refuse("answer", () => full); await page.start();
    expect(sent).toHaveLength(1); expect(page.said()).toContain("The answer came back, but this browser has no room left to save it"); expect(journal()?.status).toBe("uncertain"); await page.close();
    full = false; const back = await tab(); await back.press(AGAIN); expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(back.said()).toContain("Counting now");
  });
  it.each(["new count", "number", "tick"])("says there is no room for the %s, and saves it once there is", async what => {
    const page = await tab(); let full = true; refuse(what, () => full); await page.start(); if (what !== "new count") await page.type(SEALED, "3"); if (what === "tick") await page.tick();
    expect(page.said()).toContain("This browser has no room left to save"); expect(page.find("Record count")?.disabled).toBe(true);
    if (what !== "tick") { await page.press("Try saving again"); expect(page.said()).toContain("This browser still has no room left to save"); }
    full = false; await page.press("Try saving again"); expect(page.said()).toContain("Saved. You can keep counting."); await page.tick(); await page.press("Record count"); expect(page.said()).toContain(RECORDED);
  });
});

describe("closing a count", () => {
  it("makes the same part ready again after a discard", async () => {
    const page = await tab(); await page.start(); const begun = sent[0].operationKey; await page.type(SEALED, "9"); await page.press("Discard this count and start over");
    expect(page.said()).toContain("Part 1 of 1 · 2 lines · ready to start"); expect(plan()).toMatchObject({ currentIndex: 0 });
    await page.start(); expect(sent[1].operationKey).not.toBe(begun); expect(page.container.querySelector<HTMLInputElement>(`input[aria-label^="${SEALED}"]`)?.value).toBe("4");
  });
  it("closes a refused count with its attempt, keeps its numbers to look at, and starts from current stock", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.tick(); answers = ["stale"]; await page.press("Record count");
    expect(page.find("Record count")?.disabled).toBe(true); await page.press("Discard and reload stock");
    expect(journal()).toBeNull(); expect(page.find("Record count")).toBeUndefined(); expect(readCountForm(localStorage, user, scope)).toBeNull();
    expect(page.container.querySelector('[aria-label="Numbers not recorded"]')?.textContent).toContain("3 sealed"); expect(page.said()).toContain("Part 1 of 1 · 2 lines · ready to start");
    await page.start(); await page.tick(); await page.press("Record count"); await page.press("Start another count");
    expect(page.container.querySelector('[aria-label="Numbers not recorded"]')).toBeNull(); expect(plan().slices[0].status).toBe("complete");
  });
  it("says a count is closed when the plan couldn’t be updated, and finishes when asked again", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); const backing = window.localStorage; let full = true;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: backing.getItem.bind(backing), removeItem: backing.removeItem.bind(backing),
      setItem: (key: string, value: string) => { if (full && key.startsWith("terroir:count-plan:")) throw new Error("full"); backing.setItem(key, value); } } as unknown as Storage);
    await page.press("Discard this count and start over");
    expect(page.said()).toContain("This count is closed and its numbers are kept for reading"); expect(page.said()).not.toContain("stay open");
    full = false; await page.press("Clear this closed count"); expect(readCountForm(backing, user, scope)).toBeNull(); expect(plan().slices[0].status).toBe("planned");
  });
  async function refused(value = "3") { const page = await tab(); await page.start(); await page.type(SEALED, value); await page.tick(); answers = ["stale"]; await page.press("Record count"); return page; }
  const kept = (page: Awaited<ReturnType<typeof tab>>) => page.container.querySelector('[aria-label="Numbers not recorded"]');
  it("closes a refused count whose numbers are gone, keeps what was sent, and starts its part again", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.tick(); answers = ["lost", "stale"]; await page.press("Record count"); await page.close();
    localStorage.removeItem(countFormKey(user, scope)); const back = await tab(); await back.press(AGAIN); await back.press(AGAIN); expect(journal()?.status).toBe("stale"); expect(plan().slices[0].status).toBe("active");
    await back.press("Discard and reload stock"); expect(journal()).toBeNull(); expect(kept(back)?.textContent).toContain("3 bottles (expected 4)");
    expect(back.said()).toContain("The count was closed without recording"); expect(back.said()).toContain("Part 1 of 1 · 2 lines · ready to start");
    await back.start(); expect(sent.at(-1)?.operationKey).not.toBe(sent[0].operationKey); await back.tick(); await back.press("Record count"); expect(back.said()).toContain(RECORDED);
  });
  it("closes a refused count on a full device by letting go of finished plans", async () => {
    const page = await refused(), archive = `${countPlanKey(user, scope)}:archive:${id(1)}`; localStorage.setItem(archive, "finished");
    const backing = device((key, writing) => writing && localStorage.getItem(archive) !== null ? new DOMException("full", "QuotaExceededError") : null);
    await page.press("Discard and reload stock"); expect(backing.getItem(archive)).toBeNull(); expect(journal()).toBeNull(); expect(kept(page)?.textContent).toContain("3 sealed"); expect(plan().slices[0].status).toBe("planned");
  });
  it("keeps finished plans when closing fails for another reason than a full device", async () => {
    const page = await tab(); await page.start(); const archive = `${countPlanKey(user, scope)}:archive:${id(1)}`; localStorage.setItem(archive, "finished");
    localStorage.setItem(`${countFormKey(user, scope)}:retired`, "broken"); const before = localStorage.getItem(countFormKey(user, scope));
    await page.press("Discard this count and start over"); expect(page.said()).toContain("The count couldn’t be closed"); expect(localStorage.getItem(archive)).toBe("finished"); expect(localStorage.getItem(countFormKey(user, scope))).toBe(before);
  });
  it("keeps a refusal whose numbers can be read again until they are on screen", async () => {
    const page = await refused(), key = countFormKey(user, scope); await page.close(); const backing = window.localStorage; let hidden = true;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: (name: string) => { if (hidden && name === key) throw new Error("unreadable"); return backing.getItem(name); }, get length() { return backing.length; }, key: backing.key.bind(backing),
      removeItem: backing.removeItem.bind(backing), setItem: backing.setItem.bind(backing) } as unknown as Storage);
    const back = await tab(); hidden = false; await back.press("Discard and reload stock");
    expect(back.said()).toContain("can be read again, so nothing was discarded. Reload the page"); expect(journal()?.status).toBe("stale"); expect(readCountForm(backing, user, scope)).not.toBeNull(); await back.close();
    const again = await tab(); await again.press("Discard and reload stock"); expect(journal()).toBeNull(); expect(kept(again)?.textContent).toContain("3 sealed"); expect(plan().slices[0].status).toBe("planned");
  });
  it("says when a recorded count couldn’t be marked in the plan, and does it when asked again", async () => {
    const page = await tab(); await page.start(); await page.tick(); answers = ["lost"]; await page.press("Record count"); await page.close(); localStorage.removeItem(countFormKey(user, scope)); let refuse = true;
    device((key, writing) => refuse && writing && key.startsWith("terroir:count-plan:") ? new Error("refused") : null); const back = await tab(); await back.press(AGAIN); await back.press(AGAIN); expect(journal()?.status).toBe("confirmed");
    const panel = () => back.container.querySelector('[aria-label="Count plan not updated"]'); expect(panel()?.textContent).toContain("still shows as in progress"); expect(back.said()).not.toContain("Every part of this count is done");
    await back.press("Update the count plan"); expect(panel()).not.toBeNull(); refuse = false; await back.press("Update the count plan");
    expect(panel()).toBeNull(); expect(plan().slices[0].status).toBe("complete"); expect(back.said()).toContain("Every part of this count is done or set aside.");
  });
  it("names the button that finishes closing a refused count, and says it is closed only once it is", async () => {
    const page = await refused(); let stop: "plan" | "entry" | null = "plan";
    device((key, writing) => stop === "plan" && writing && key.startsWith("terroir:count-plan:") || stop === "entry" && !writing && key.includes("physical") ? new Error("refused") : null);
    await page.press("Discard and reload stock"); expect(page.said()).toContain("Press “Discard and reload stock” to try again."); expect(page.said()).not.toContain("Press “Clear this closed count”");
    stop = "entry"; await page.press("Discard and reload stock"); expect(journal()?.status).toBe("stale"); expect(page.said()).toContain("The entry is still saved"); expect(page.said()).not.toContain("The count was closed without recording");
    await page.close(); stop = null; const back = await tab(); await back.press("Discard and reload stock");
    expect(journal()).toBeNull(); expect(back.said()).toContain("The count was closed without recording"); expect(kept(back)?.textContent).toContain("3 sealed"); expect(plan().slices[0].status).toBe("planned");
  });
  it("keeps the refused numbers until a recorded count covers all of them", async () => {
    const page = await refused(); await page.press("Discard and reload stock"); await page.close();
    const key = `${countFormKey(user, scope)}:refused`, copy = JSON.parse(localStorage.getItem(key)!), other = { lotId: id(34), custodyLocationId: RACK };
    copy.session.sessionId = id(44); copy.session.lots.push({ ...other, packageCount: 1, postingVersion: 1 }); copy.session.selector.lotLocations.push(other); copy.session.display.lots.push({ ...other, locationLabel: "Rack", wineName: "Wine" });
    copy.sealedTargets[countLotTargetKey(other)] = "1"; localStorage.setItem(key, JSON.stringify(copy));
    const back = await tab(); expect(kept(back)?.textContent).toContain("Numbers from the last count that wasn’t recorded");
    await back.start(); await back.tick(); await back.press("Record count"); await back.press("Start another count"); expect(kept(back)).not.toBeNull(); expect(localStorage.getItem(key)).not.toBeNull();
  });
  it("doesn’t say a closed count can’t be recorded while it was sent and has no answer, nor once it is recorded", async () => {
    const page = await tab(); await page.start(); await page.tick(); answers = ["lost"]; await page.press("Record count"); await page.close();
    retireCountSession(localStorage, user, scope, readCountForm(localStorage, user, scope)!.session.sessionId); const back = await tab();
    expect(back.said()).toContain("This count was closed after it was sent, so it may still be recorded"); expect(back.said()).not.toContain("it can’t be recorded"); expect(back.said()).not.toContain("Clear it to start a new count");
    await back.press(AGAIN); expect(back.said()).toContain(RECORDED); expect(back.said()).not.toContain("it can’t be recorded"); expect(back.said()).not.toContain("it may still be recorded");
  });
  it("leaves no ticks or outside amounts behind for closed counts", async () => {
    const page = await tab();
    for (let round = 0; round < 3; round++) { await page.start(); await page.tick(); await page.press("Discard this count and start over"); }
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!); expect(keys.filter(key => /count-(reviewed|outside)/.test(key))).toEqual([]);
  });
});

describe("an older count that can’t be read without guessing", () => {
  const lot = { lotId: LOT, custodyLocationId: RACK, packageCount: 4, postingVersion: 2 };
  const session = { version: 1 as const, kind: "count_session" as const, sessionId: id(45), operationKey: id(46), scope, cutoff: "2026-10-13T12:00:00Z", bottles: [], lots: [lot, { ...lot, custodyLocationId: id(35) }] };
  const key = countFormKey(user, scope), raw = JSON.stringify({ ...freshCountForm(user, session), version: 1, sealedTargets: { [LOT]: "7" } });
  it("is set aside unchanged when asked, and a new count starts", async () => {
    localStorage.setItem(key, raw); const page = await tab(); expect(localStorage.getItem(key)).toBe(raw);
    await page.press("Set the older count aside");
    expect(localStorage.getItem(key)).toBeNull(); expect(localStorage.getItem(`${key}:set-aside:${id(45)}`)).toBe(raw);
    await page.start(); expect(page.said()).toContain("Counting now");
  });
  it("stays until a sent count has its answer", async () => {
    localStorage.setItem(key, raw);
    const request = physicalRequestSchema.parse({ version: 1, actorUserId: user, scope, operationKey: id(47), action: "count", command: { version: 2, kind: "physical_count", ...scope, operationKey: id(47), sessionId: id(45), entries: [],
      sealedEntries: session.lots.map(row => ({ lotId: row.lotId, custodyLocationId: row.custodyLocationId, expectedPackages: 4, expectedPostingVersion: 2, targetPackages: 4, note: null })) } });
    expect(freezePhysicalRequest(localStorage, "count", request, null).ok).toBe(true); retainPhysicalOutcome(localStorage, "count", request, "uncertain");
    const page = await tab(); expect(page.find("Set the older count aside")?.disabled).toBe(true);
    await page.press(AGAIN); expect(counts()).toEqual([]); await page.press(AGAIN); expect(counts()).toHaveLength(1); expect(localStorage.getItem(key)).toBe(raw);
    await page.press("Set the older count aside"); expect(localStorage.getItem(`${key}:set-aside:${id(45)}`)).toBe(raw);
  });
});

describe("while counting", () => {
  it("keeps the line being typed in on screen under a filter", async () => {
    const page = await tab(); await page.start(); await page.type(SEALED, "3"); await page.show("Different from expected");
    const input = () => page.container.querySelector<HTMLInputElement>(`input[aria-label^="${SEALED}"]`);
    await page.type(SEALED, ""); expect(input()).not.toBeNull(); await page.type(SEALED, "4"); expect(input()?.value).toBe("4");
    await page.show("Everything"); await page.show("Different from expected"); expect(input()).toBeNull();
  });
  it("doesn’t leave “Stock hasn’t changed” standing after a count of open bottles is recorded", async () => {
    now = { ...stock(0), lots: [] }; const page = await tab();
    await act(async () => page.container.querySelector<HTMLInputElement>("input[data-count-slice-review]")!.click()); await page.press("Start counting (1 line)");
    await page.type("ml left in the bottle", "300"); await page.tick(); expect(page.said()).toContain("Stock hasn’t changed.");
    await page.press("Record count"); expect(page.said()).toContain(RECORDED); expect(page.said()).not.toContain("Stock hasn’t changed.");
  });
});
