import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { mount } from "@/test/render";

import type { Refused } from "./clubs-api";
import { ClubsProblem, ClubsReader } from "./clubs-reader";
import { alertText, bo, buttons, comeBack, cy, eachTest, focused, goTo, link, loseAccount, press, settle, signIn } from "./clubs-test-helpers";

const here = eachTest();

describe("whose page it is", () => {
  const open = async (isForm = false) => {
    await mount(<main><h1 tabIndex={-1}>Clubs</h1><ClubsReader isForm={isForm}>{(accountId, check) => <div key={accountId}><output>{`${accountId} ${check}`}</output><input /></div>}</ClubsReader></main>);
    await settle();
  };
  const typed = () => document.querySelector("input")?.value;
  const shown = () => { const output = document.querySelector("output"); return output?.closest("[hidden]") ? "held" : (output?.textContent ?? null); };

  it("is the signed-in person's, held while a return to the tab asks again, and then read again", async () => {
    await open();
    expect(shown()).toBe(`${bo} 1`);
    document.querySelector("input")!.value = "Tuesday";
    const back = loseAccount();
    await comeBack();
    expect([shown(), alertText()]).toEqual(["held", "We can’t show which account is signed in right now."]);
    // Another try without an answer, and it still waits out of sight.
    await press("Try again");
    expect([shown(), alertText() !== null]).toEqual(["held", true]);
    back();
    await press("Try again");
    expect([shown(), typed()]).toEqual([`${bo} 2`, "Tuesday"]);
    const coming = comeBack();
    expect(shown()).toBe("held");
    await coming;
    expect(shown()).toBe(`${bo} 3`);
  });

  it("is a visitor's, who keeps it when a return to the tab gets no answer", async () => {
    here.server.signedIn = null;
    await open();
    expect(shown()).toBe("null 1");
    const back = loseAccount();
    await comeBack();
    expect([shown(), alertText()]).toEqual(["null 1", "We can’t show which account is signed in right now."]);
    back();
    await press("Try again");
    expect([shown(), alertText()]).toEqual(["null 2", null]);
  });

  it("shows a visitor's page to nobody who signed in since", async () => {
    here.server.signedIn = null;
    await open();
    const back = loseAccount();
    await signIn(here.server, cy);
    expect(shown()).toBeNull();
    back();
    await press("Try again");
    expect(shown()).toBe(`${cy} 2`);
  });

  it("shows nothing of a person whose sign-in changed while nobody can say to whom", async () => {
    await open();
    document.querySelector("input")!.value = "Tuesday";
    loseAccount();
    await signIn(here.server, cy);
    expect([shown(), typed()]).toEqual([null, undefined]);
  });

  it("says to somebody who may have typed that it is kept, also when they were signed out", async () => {
    await open(true);
    const back = loseAccount();
    await comeBack();
    expect(alertText()).toBe("We can’t show which account is signed in right now. Anything you typed is still here.");
    back();
    here.server.signedIn = null;
    await press("Try again");
    expect([shown(), alertText(), link("Sign in") !== null]).toEqual(["null 2", "You were signed out. Sign in again, and the words you typed are here. Photos may have to be added again.", true]);
    await comeBack();
    expect(alertText()).toContain("You were signed out.");
    await signIn(here.server, bo);
    expect([shown(), alertText()]).toEqual([`${bo} 4`, null]);
  });

  it("says that somebody was signed out, but not to a visitor", async () => {
    await open();
    here.server.signedIn = null;
    await comeBack();
    expect(alertText()).toBe("You were signed out. Sign in again to go on.");
    // Whoever signs out themselves knows it.
    await signIn(here.server, null);
    expect([shown(), alertText()]).toEqual(["null 3", null]);
  });
});

describe("a problem", () => {
  const show = (code: Refused["code"], props: Partial<Parameters<typeof ClubsProblem>[0]> = {}) => mount(<ClubsProblem problem={{ code, words: "Something is wrong." }} {...props} />);
  const ways = () => [...document.querySelectorAll("a")].map((one) => `${one.textContent} ${one.getAttribute("href")}`);

  it.each([
    ["PEOPLE_NOT_JOINED", "Join Terroir /pilot/people/join"], ["PEOPLE_AGE_NEEDED", "Open your profile /pilot/people/me"], ["PEOPLE_CONSENT_NEEDED", "Open your profile /pilot/people/me"],
    ["age_needed", "Confirm your age /pilot/age"], ["SETUP_AUTH_REQUIRED", `Sign in /login?next=${encodeURIComponent("/pilot/clubs/club?id=1")}`],
  ] as const)("with %s has a way on, and no useless retry", async (code, way) => {
    goTo("/pilot/clubs/club?id=1");
    await show(code, { onRetry: vi.fn() });
    expect([ways(), buttons()]).toEqual([[way], []]);
  });

  it("can be tried again only when that may help", async () => {
    for (const code of ["CLUBS_NOT_FOUND", "SAFETY_SUSPENDED", "refused"] as const) await show(code, { onRetry: vi.fn() });
    expect(buttons()).toEqual([]);
    for (const code of ["unknown", "ACCOUNT_CHANGED"] as const) await show(code, { onRetry: vi.fn() });
    expect(buttons()).toEqual(["Try again", "Try again"]);
    await show("unknown");
    expect(buttons()).toHaveLength(2);
    // Two of them on one page can be told apart.
    await show("unknown", { onRetry: vi.fn(), of: "your clubs" });
    expect(document.querySelector('[aria-label="Try again: your clubs"]')).not.toBeNull();
  });

  it("is no alarm when a part isn't built", async () => {
    await show("not_ready");
    expect(alertText()).toBeNull();
  });

  it("takes the focus that a pressed button lost, but not from somebody who types or went elsewhere", async () => {
    await mount(<section><input /><button>Send</button></section>);
    const press = async (onto: string) => {
      document.querySelector<HTMLElement>(onto)?.focus();
      const { remove } = await showIn(document.querySelector("section")!);
      const words = focused();
      await remove();
      return words;
    };
    expect([await press("button"), await press("input"), await press("none")]).toEqual(["Something is wrong.", "", "Something is wrong."]);
    await mount(<button id="far">Far</button>);
    expect(await press("#far")).toBe("Far");
  });

  it("of a page keeps the focus where it is, and Try again moves it to the title above", async () => {
    const retry = vi.fn();
    function Page() { const [isGone, setIsGone] = useState(false); return <section><h2 tabIndex={-1}>Your clubs</h2>{isGone ? null : <ClubsProblem problem={{ code: "unknown", words: "No answer." }} onRetry={() => { retry(); setIsGone(true); }} />}</section>; }
    await mount(<Page />);
    expect(focused()).toBeNull();
    await press("Try again");
    expect([focused(), retry.mock.calls.length]).toEqual(["Your clubs", 1]);
  });

  /** Draws a problem inside an element that is on the page already. */
  async function showIn(place: Element) {
    const { act } = await import("react"), { createRoot } = await import("react-dom/client");
    const box = place.appendChild(document.createElement("div")), root = createRoot(box);
    await act(async () => root.render(<ClubsProblem problem={{ code: "refused", words: "Something is wrong." }} />));
    return { remove: async () => { await act(async () => root.unmount()); box.remove(); (document.activeElement as HTMLElement | null)?.blur(); } };
  }
});
