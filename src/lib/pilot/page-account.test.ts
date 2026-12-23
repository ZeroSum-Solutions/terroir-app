import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPilotSessionBridge, isPilotVisibilityCheck } from "./navigation-events";
import { accountCheck, checkedAccountId, confirmAccount, confirmedAccountId, onAccountChecked, recheckAccount, recheckEveryTab } from "./page-account";

type Message = { type: string; sender: string };
/** What this page told the other tabs, and a way for another tab to say something here. */
let told: string[];
let hear: (message: Message) => void;
let events: string[];
let dispose: () => void;
const noted = (event: Event) => { events.push(isPilotVisibilityCheck(event) ? "recheck" : "changed"); };

beforeEach(() => {
  window.dispatchEvent(new Event("terroir:session-changed"));
  told = []; events = [];
  vi.stubGlobal("BroadcastChannel", class {
    set onmessage(listener: (event: MessageEvent) => void) { hear = (message) => listener(new MessageEvent("message", { data: message })); }
    postMessage(message: Message) { told.push(message.type); }
    close() {}
  });
  dispose = installPilotSessionBridge();
  window.addEventListener("terroir:session-changed", noted);
});
afterEach(() => { window.removeEventListener("terroir:session-changed", noted); dispose(); vi.unstubAllGlobals(); });

describe("who this page is about", () => {
  it("tells every other tab, once, when the server names someone else than before", () => {
    expect(confirmAccount("a1")).toBe(true); expect(confirmAccount("a1")).toBe(true);
    expect(told).toEqual([]); expect(events).toEqual([]);
    expect(confirmAccount("b2")).toBe(false);
    expect(told).toEqual(["session-changed"]); expect(events).toEqual(["changed"]); expect(confirmedAccountId()).toBeNull();
    // Reading again confirms them here, and there is nothing more to tell.
    expect(confirmAccount("b2")).toBe(true); expect(told).toHaveLength(1);
  });

  it("asks again on this page alone, or in every tab when a late answer may have changed the shared sign-in", () => {
    confirmAccount("a1");
    recheckAccount();
    expect(told).toEqual([]); expect(events).toEqual(["recheck"]);
    recheckEveryTab();
    expect(told).toEqual(["account-recheck"]); expect(events).toEqual(["recheck", "recheck"]); expect(confirmedAccountId()).toBe("a1");
  });

  it("has checked nobody after a return to the tab until an answer asked for since, and tells who listens", () => {
    const listener = vi.fn(), stop = onAccountChecked(listener), asked = accountCheck();
    confirmAccount("a1", asked); expect(checkedAccountId()).toBe("a1");
    recheckAccount();
    expect(checkedAccountId()).toBeNull(); expect(confirmedAccountId()).toBe("a1");
    confirmAccount("a1", asked); expect(checkedAccountId()).toBeNull();
    confirmAccount("a1", accountCheck()); expect(checkedAccountId()).toBe("a1");
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    window.dispatchEvent(new Event("terroir:session-changed"));
    expect(checkedAccountId()).toBeNull(); expect(listener).toHaveBeenCalledTimes(3);
  });

  it("takes another tab's request as a soft check that forgets nobody, and passes it to no one", () => {
    confirmAccount("a1");
    hear({ type: "account-recheck", sender: "another-tab" });
    expect(events).toEqual(["recheck"]); expect(told).toEqual([]); expect(confirmedAccountId()).toBe("a1");
    hear({ type: "something-else", sender: "another-tab" }); expect(events).toHaveLength(1);
  });
});
