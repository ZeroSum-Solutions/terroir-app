import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actorUserId, observation, observe, receipt, scope, workspace } from "@/domains/pilot/pos/fixtures.test-helper";
import { canonicalPosRequest } from "@/domains/pilot/pos/contract";
import { advancePosOutcome, beginPosOperation, emptyPosDraft, posDoubtKey, posKey, readPosRecovery, savePosDraft, setAsidePosRecord } from "@/domains/pilot/pos/recovery";
import { queuedLocks } from "@/domains/pilot/pos/recovery-lock.test-helper";
import { PosPanel } from "./pos-panel";
import { MAY_BE_SENT } from "./pos-saved-edits";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotion(props: Record<string, unknown>) {
    const { children, initial: _i, layout: _l, layoutId: _id, layoutDependency: _d, animate: _a, transition: _t, whileTap: _w, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), div: element("div"), span: element("span"), section: element("section") }, useReducedMotion: () => true };
});

const key = posKey(actorUserId, scope), blank = { actorUserId, scope, draft: emptyPosDraft(), journal: null };
const ASK = "Keep a copy and start a new sales record", YES = "Yes, keep a copy and start a new sales record", FIELD = "Till record number";
const latest = { ...workspace, period: { from: "2026-11-07T17:00:00.000Z", to: "2026-12-22T17:00:00.000Z", latest: true, shortened: false } };
const older = { ...latest, period: { ...latest.period, latest: false } };
const changed = { ...latest, observations: [{ ...observation, sourceEventId: "Register-sale-99" }] };
let root: Root, container: HTMLDivElement, locks: ReturnType<typeof queuedLocks>, status: number, answer: unknown;

const has = (words: string) => container.textContent!.includes(words);
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const field = () => container.querySelector<HTMLInputElement>(`[aria-label="${FIELD}"]`);
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((done) => setTimeout(done, 0)); });
async function click(label: string) {
  const found = button(label);
  if (!found) throw new Error(`Missing ${label}`);
  await act(async () => found.click());
  await settle();
}
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
    field()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function mount() {
  await act(async () => root.render(<PosPanel actorUserId={actorUserId} scope={scope} />));
  await click("Sales records");
}
const copies = () => Object.keys(localStorage).filter((name) => name.startsWith(`${key}:damaged:`)).map((name) => localStorage.getItem(name));
const leaves = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }));
/** Whether entry is really closed: the form is open and its field takes nothing. */
async function locked() {
  if (!field()) await click("Enter a sale by hand");
  return field()!.disabled;
}

beforeEach(() => {
  localStorage.clear();
  status = 200;
  answer = latest;
  locks = queuedLocks();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn() });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(answer, { status })));
  Object.defineProperty(navigator, "locks", { configurable: true, value: locks });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  Reflect.deleteProperty(navigator, "locks");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a damaged sales record", () => {
  it("is set aside with a copy after a confirm, then the latest sales open entry again", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    expect(has("is damaged")).toBe(true);
    await click(ASK);
    expect(copies()).toEqual([]);
    answer = changed;
    await click(YES);
    expect(copies()).toEqual(["corrupt"]);
    expect([has("Register-sale-99"), has(MAY_BE_SENT), has("A copy of the damaged sales record is kept")]).toEqual([true, false, true]);
    expect(await locked()).toBe(false);
    await type("41");
    await settle();
    expect(readPosRecovery(actorUserId, scope).draft.sourceEventId).toBe("41");
  });

  it("keeps entry closed and warned about until the latest sales are read, not older ones", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    status = 500;
    await click(YES);
    expect([has(MAY_BE_SENT), await locked()]).toEqual([true, true]);
    status = 200;
    answer = older;
    await click("Show older sales");
    expect([has(MAY_BE_SENT), await locked()]).toEqual([true, true]);
    answer = changed;
    await click("Show the latest sales");
    expect([has(MAY_BE_SENT), await locked()]).toEqual([false, false]);
  });

  it("keeps entry closed after a reload too, until the latest sales are read", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    status = 500;
    await click(YES);
    expect(copies()).toEqual(["corrupt"]);
    await act(async () => root.unmount());
    root = createRoot(container);
    await mount();
    status = 200;
    answer = older;
    await act(async () => {
      const day = container.querySelector<HTMLInputElement>('[aria-label="Show sales up to the end of this day"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(day, "2026-11-01");
      day.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Show sales up to this day");
    expect([has(MAY_BE_SENT), await locked()]).toEqual([true, true]);
    answer = changed;
    await click("Show the latest sales");
    expect([has(MAY_BE_SENT), await locked()]).toEqual([false, false]);
  });

  it("asks for that read once, and not again on later visits", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    await click(YES);
    expect(await locked()).toBe(false);
    await act(async () => root.unmount());
    root = createRoot(container);
    status = 500;
    await mount();
    expect([copies(), has(MAY_BE_SENT)]).toEqual([["corrupt"], false]);
  });

  it("closes entry in a tab that was already open when another one set the record aside", async () => {
    await mount();
    expect(await locked()).toBe(false);
    localStorage.setItem(key, "corrupt");
    expect(setAsidePosRecord(actorUserId, scope)).toBe("set_aside");
    status = 500;
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: posDoubtKey(actorUserId, scope), newValue: "1" })); });
    await settle();
    expect([has(MAY_BE_SENT), await locked()]).toEqual([true, true]);
    status = 200;
    await click("Try loading sales records again");
    expect([has(MAY_BE_SENT), await locked()]).toEqual([false, false]);
  });

  it("stays closed until a new read when another tab repaired the record first", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    localStorage.removeItem(key);
    savePosDraft(blank, { ...blank.draft, sourceEventId: "52" });
    status = 500;
    await click(YES);
    expect([has(MAY_BE_SENT), copies(), await locked()]).toEqual([true, [], true]);
    status = 200;
    await click("Try loading sales records again");
    expect([await locked(), field()!.value]).toEqual([false, "52"]);
  });

  it("reads the latest sales when the record is found repaired while older ones are shown", async () => {
    await mount();
    answer = older;
    localStorage.setItem(key, "corrupt");
    await click("Show older sales");
    expect(has("is damaged")).toBe(true);
    localStorage.removeItem(key);
    answer = changed;
    await click("Try saving sales edits again");
    expect([has("Register-sale-99"), await locked()]).toEqual([true, false]);
  });

  it("stays marked when an edit is saved after its record couldn't be read", async () => {
    await mount();
    await click("Enter a sale by hand");
    localStorage.setItem(key, "corrupt");
    await type("61");
    await settle();
    await click("Use what is saved");
    expect(has(MAY_BE_SENT)).toBe(true);
    localStorage.removeItem(key);
    status = 500;
    await click("Try saving sales edits again");
    expect(readPosRecovery(actorUserId, scope).draft.sourceEventId).toBe("61");
    expect([has(MAY_BE_SENT), await locked()]).toEqual([true, true]);
    status = 200;
    await click("Try loading sales records again");
    expect([await locked(), field()!.value]).toEqual([false, "61"]);
  });

  it("is left alone when it is declined, when no copy can be kept and when the browser has no locks", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    await click("Cancel");
    await click(ASK);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await click(YES);
    full.mockRestore();
    expect([has("couldn’t keep a copy"), button("Leave without sales edits") !== undefined]).toEqual([true, true]);
    Reflect.deleteProperty(navigator, "locks");
    if (!button(YES)) await click(ASK);
    await click(YES);
    expect(has("can’t safely replace")).toBe(true);
    expect([localStorage.getItem(key), copies()]).toEqual(["corrupt", []]);
  });

  it("is not offered when storage itself can't be used", async () => {
    const broken = vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("unavailable"); });
    await mount();
    expect([button(ASK), button("Try saving sales edits again") !== undefined]).toEqual([undefined, true]);
    broken.mockRestore();
  });
});

const visible = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
const seedConfirmed = () => {
  beginPosOperation({ ...blank, journal: { request: observe, label: "Kept", status: "uncertain" } }, null);
  advancePosOutcome(observe, { status: "confirmed", receipt });
};

describe("what a review found", () => {
  it.each([["", "Try saving sales edits again"], ["3", "Keep the details here"]])("reads the sales before entry opens when a failed save is tried again directly (first %j)", async (first, choice) => {
    await mount();
    await click("Enter a sale by hand");
    if (first) { await type(first); await settle(); }
    localStorage.setItem(key, "corrupt");
    await type("61");
    await settle();
    localStorage.removeItem(key);
    status = 500;
    await click("Try saving sales edits again");
    if (button(choice)) await click(choice);
    expect([has(MAY_BE_SENT), await locked()]).toEqual([true, true]);
    status = 200;
    await click("Try loading sales records again");
    expect([await locked(), field()!.value]).toEqual([false, "61"]);
  });

  it("takes nothing typed while a cleared result waits for its turn", async () => {
    seedConfirmed();
    await mount();
    await click("Enter a sale by hand");
    const release = locks.hold();
    await click("Enter another sales record");
    expect(field()!.disabled).toBe(true);
    release();
    await settle();
    expect([field()!.disabled, has("also changed in another tab"), readPosRecovery(actorUserId, scope).journal]).toEqual([false, false, null]);
  });

  it("opens entry again after the person comes back to the tab", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    status = 500;
    await click(YES);
    status = 200;
    await visible();
    await settle();
    expect([has(MAY_BE_SENT), await locked()]).toEqual([false, false]);
  });

  it("sets nothing aside once the person left while it waited", async () => {
    localStorage.setItem(key, "corrupt");
    await mount();
    await click(ASK);
    const release = locks.hold();
    await click(YES);
    await click("Leave without sales edits");
    release();
    await settle();
    expect([localStorage.getItem(key), copies()]).toEqual(["corrupt", []]);
  });

  it("reads the sales again when more was typed while a save over a settled send waited", async () => {
    await mount();
    await click("Enter a sale by hand");
    seedConfirmed();
    await type("7");
    await settle();
    const reads = vi.mocked(fetch).mock.calls.length, release = locks.hold();
    await click("Keep the details here");
    await type("71");
    release();
    await settle();
    expect(readPosRecovery(actorUserId, scope).draft.sourceEventId).toBe("71");
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(reads);
  });
});

describe("writes that wait for their turn", () => {
  it("shows what is typed at once, holds the page, and saves the last of it", async () => {
    await mount();
    await click("Enter a sale by hand");
    const release = locks.hold();
    for (const words of ["7", "71", "712"]) {
      await type(words);
      expect(field()!.value).toBe(words);
    }
    expect([localStorage.getItem(key), leaves()]).toEqual([null, false]);
    release();
    await settle();
    expect([readPosRecovery(actorUserId, scope).draft.sourceEventId, field()!.value, leaves()]).toEqual(["712", "712", true]);
  });

  it("hands back what another tab saved while this one waited", async () => {
    await mount();
    await click("Enter a sale by hand");
    const release = locks.hold();
    await type("8");
    savePosDraft(blank, { ...blank.draft, sourceEventId: "9" });
    release();
    await settle();
    expect([has("also changed in another tab"), readPosRecovery(actorUserId, scope).draft.sourceEventId]).toEqual([true, "9"]);
  });

  it("sends a kept record once for two presses, and takes a turn to start and to settle", async () => {
    beginPosOperation({ ...blank, journal: { request: observe, label: "Kept", status: "uncertain" } }, null);
    await mount();
    vi.mocked(fetch).mockImplementation(async (_url, init) => Response.json(init?.method === "POST" ? { actorUserId, scope, canonicalRequest: canonicalPosRequest(observe), receipt } : latest));
    const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").length;
    const before = locks.names.length, release = locks.hold(), send = button("Check and send the sales record again")!;
    await act(async () => { send.click(); send.click(); });
    expect(posts()).toBe(0);
    release();
    await settle();
    expect([posts(), locks.names.length - before, readPosRecovery(actorUserId, scope).journal?.status]).toEqual([1, 2, "confirmed"]);
  });

  it("writes nothing when access ended before its turn came", async () => {
    await mount();
    await click("Enter a sale by hand");
    const release = locks.hold();
    await type("5");
    answer = { actorUserId, scope, permission: false, packages: [], observations: [], events: [], links: [] };
    await click("Show older sales");
    release();
    await settle();
    expect(localStorage.getItem(key)).toBeNull();
  });
});
