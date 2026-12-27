import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { sessionCount } from "@/lib/pilot/page-account";
import { cleanup, click, mount } from "@/test/render";
import { useSignedInAccount } from "../../account/use-signed-in-account";
import { backToTab, button, field, fill, installPeopleServer, later, refusal, said, send, server, sessionChanged, visible } from "../people.test-helper";
import { SaidLine, useMe } from "../use-me";
import JoinPage from "./page";

/** A tablet that several people use: what one of them typed, sent or was told never reaches the next. */
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const PASSWORD = "an invented password";
const FILLED = { email: "ada@example.test", password: PASSWORD, passwordAgain: PASSWORD, handle: "cellar_door", displayName: "Ada Example", country: "PT", oldEnough: true, agreed: true };
const NOT_SAVED = "What was last sent from this page was not saved, because the account on this device changed.";
/** Someone who has not finished joining signs in, on this device but not on this page. */
const signIn = async () => { server.account = await server.world.addAccount({ marked: true }); };
async function open({ signedIn }: { signedIn: boolean }) {
  if (signedIn) await signIn();
  const page = await mount(<JoinPage />);
  fill(page, FILLED);
  return page;
}
const lost = async () => { throw new TypeError("offline"); };
const typed = (page: Element) => ["handle", "displayName", "country"].map((name) => field(page, name).value).join("") + ["oldEnough", "agreed"].filter((name) => field(page, name).checked).join("");

describe("what one person typed", () => {
  it("is gone when someone else is there on a return to the tab", async () => {
    const page = await open({ signedIn: true });
    await signIn();
    await backToTab();
    expect(typed(page)).toBe("");
    // The email read has no say in it.
    fill(page, FILLED);
    server.email = null;
    await signIn();
    await backToTab();
    expect(typed(page)).toBe("");
  });

  it("is asked of the next person once: a slower read does not take away what they began to type", async () => {
    const page = await open({ signedIn: true });
    const slow = later(), answers = globalThis.fetch;
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { if (address === "/api/pilot/account") await slow.wait; return answers(address, init); });
    await signIn();
    await backToTab();
    fill(page, { handle: "bee_typed" });
    act(() => field(page, "handle").focus());
    await slow.release();
    expect([field(page, "handle").value, document.activeElement]).toEqual(["bee_typed", field(page, "handle")]);
  });

  it("covers a password that was shown when someone comes back to the tab, and when the page is left", async () => {
    const page = await open({ signedIn: false });
    const shown = () => ["password", "passwordAgain"].map((name) => field(page, name).type);
    const show = () => click([...page.querySelectorAll("label")].find((one) => one.textContent === "Show passwords")!.querySelector("input")!);
    server.onRead = () => new Promise(() => {});
    for (const comesOrGoes of [backToTab, () => act(async () => { window.dispatchEvent(new Event("pagehide")); })]) {
      await show();
      expect(shown()).toEqual(["text", "text"]);
      await comesOrGoes();
      expect(shown()).toEqual(["password", "password"]);
    }
  });

  it("is off the screen as soon as someone signs in, before the page knows who", async () => {
    const page = await open({ signedIn: false });
    server.onRead = () => new Promise(() => {});
    await sessionChanged();
    expect(field(page, "email")).toBeNull();
  });

  it.each([[false, "PEOPLE_ALREADY_SIGNED_IN"], [true, "ACCOUNT_CHANGED"]] as const)("is gone when someone else is signed in and the check fails, with a way on: %s, %s", async (signedIn, code) => {
    const page = await open({ signedIn });
    await signIn();
    server.onRead = lost;
    await send(page);
    expect(page.querySelector("form")).toBeNull();
    expect(visible(page)).not.toContain("Anything you typed is still here");
    expect(said(page)).toEqual([PEOPLE_REFUSALS[code].message, expect.stringContaining("Check the connection")]);
    expect(button(page, "Try again")).toBeTruthy();
    server.onRead = (reply) => reply();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(typed(page)).toBe("");
    expect(visible(page)).toContain("Not you? Sign out first");
    // The page asked again by itself, so the person who sent the form may still be reading why it is gone.
    expect(said(page)).toEqual([PEOPLE_REFUSALS[code].message]);
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("does not stay in the tab after a clear answer, after leaving the page, or once it is cleared", async () => {
    const page = await open({ signedIn: true });
    server.onSend = async () => refusal("PEOPLE_KEY_CONFLICT");
    await send(page);
    expect(sessionStorage).toHaveLength(0);
    server.onSend = lost;
    await send(page);
    expect(sessionStorage).toHaveLength(1);
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect(sessionStorage).toHaveLength(0);
    fill(page, FILLED);
    await send(page);
    server.onRead = lost;
    await backToTab();
    await click(button(page, "Clear what I typed"));
    expect(sessionStorage).toHaveLength(0);
    server.onRead = (reply) => reply();
    await click(button(page, "Try again"));
    fill(page, FILLED);
    await send(page);
    expect(sessionStorage).toHaveLength(1);
    await cleanup();
    expect(sessionStorage).toHaveLength(0);
    expect(new Set(server.sent.map((command) => (command as { operationKey: string }).operationKey)).size).toBe(4);
  });
});

describe("what one person was told", () => {
  it.each([
    ["they sign out", async () => { server.account = null; }],
    ["someone else signs in", signIn],
  ])("goes when %s, whether the page is told or finds out by itself", async (_, next) => {
    for (const [handle, finds] of [["cellar_one", sessionChanged], ["cellar_two", backToTab]] as const) {
      const page = await open({ signedIn: true });
      fill(page, { handle });
      await send(page);
      expect(said(page)).toEqual(["You've joined Terroir."]);
      await next();
      await finds();
      expect(visible(page)).not.toContain("Welcome");
      expect(said(page)).toEqual([]);
      await cleanup();
      server.account = null;
    }
  });

  it("is off the screen as soon as someone comes back to the tab", async () => {
    const page = await open({ signedIn: true });
    await send(page);
    expect(said(page)).toEqual(["You've joined Terroir."]);
    server.onRead = () => new Promise(() => {});
    await backToTab();
    expect(said(page)).toEqual(["Checking your account…"]);
  });

  it("waits, when the answer comes after a return to the tab, until it is known who came", async () => {
    const page = await open({ signedIn: true });
    const answer = later(), read = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await send(page);
    server.onRead = async (reply) => { await read.wait; return reply(); };
    await backToTab();
    await answer.release();
    expect(visible(page)).not.toContain("You've joined Terroir.");
    await read.release();
    expect(said(page)).toEqual(["You've joined Terroir."]);
  });

  it.each([
    ["they have joined", "You've joined Terroir.", async () => {}, (reply: () => Promise<Response>) => reply()],
    ["they had joined before", "You had already joined, so nothing in this form was saved.", async () => {
      const age = { oldEnough: true, ruleVersion: "age-1", country: "PT" }, consent = { agreed: true, version: "membership-test-1" };
      await server.world.reader(server.account).run({ version: 1, kind: "join", accountId: server.account!, operationKey: crypto.randomUUID(), handle: "another_tab", displayName: "Ada Example", age, consent });
    }, (reply: () => Promise<Response>) => reply()],
    // Nobody knows who comes back to the tab, so it doesn't speak to the one who sent the form.
    ["someone else is signed in", NOT_SAVED, async () => {}, async () => refusal("ACCOUNT_CHANGED")],
  ])("is still there for them when it was said while they were in another tab: %s", async (_, line, before, reply) => {
    const page = await open({ signedIn: true });
    await before();
    const tab = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    server.onSend = reply;
    await send(page);
    act(() => (document.activeElement as HTMLElement).blur());
    // Another tab has this one ask again meanwhile, which nobody sees either.
    await backToTab();
    tab.mockRestore();
    await backToTab();
    expect(said(page)).toEqual([line]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("goes unseen when someone signs in from another tab meanwhile", async () => {
    const page = await open({ signedIn: true });
    const tab = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    server.onSend = async () => refusal("ACCOUNT_CHANGED");
    await send(page);
    await signIn();
    await sessionChanged();
    tab.mockRestore();
    await backToTab();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([]);
  });

  /** A page that a visitor can read too, such as someone's profile. */
  function Anyone() { const me = useMe(); return <><SaidLine said={me.said} /><button onClick={() => me.done("Done.", { takesFocus: true })}>Do it</button></>; }
  it("is not told to a visitor after its person signed out", async () => {
    await signIn();
    const page = await mount(<Anyone />);
    await click(button(page, "Do it"));
    expect(said(page)).toEqual(["Done."]);
    server.account = null;
    await backToTab();
    expect(said(page)).toEqual([]);
  });

  it("comes back with their page when they return, and leaves the focus alone", async () => {
    const page = await open({ signedIn: true });
    await send(page);
    expect(document.activeElement?.textContent).toContain("Welcome");
    act(() => (document.activeElement as HTMLElement).blur());
    await backToTab();
    expect([said(page), document.activeElement]).toEqual([["You've joined Terroir."], document.body]);
  });

  it("is not told as if they had sent it to whoever comes back while it is not known who that is", async () => {
    const page = await open({ signedIn: true });
    const answer = later(), read = later(), answers = globalThis.fetch;
    server.onSend = async () => { await answer.wait; return refusal("ACCOUNT_CHANGED"); };
    await send(page);
    await signIn();
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => { if (init?.method !== "POST") await read.wait; return answers(address, init); });
    await backToTab();
    await answer.release();
    await read.release();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([NOT_SAVED]);
  });

  it("is kept until the page can be read when it could not be known who came back", async () => {
    const page = await open({ signedIn: true });
    const answer = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await send(page);
    server.onRead = lost;
    await backToTab();
    await answer.release();
    expect(visible(page)).not.toContain("You've joined Terroir.");
    server.onRead = (reply) => reply();
    await click(button(page, "Try again"));
    expect(said(page)).toEqual(["You've joined Terroir."]);
  });

  it("is told also when the account that is here now is turned off", async () => {
    const page = await open({ signedIn: true });
    await signIn();
    server.onRead = async () => refusal("SETUP_ACTOR_DISABLED");
    await send(page);
    expect(said(page)).toEqual([NOT_SAVED, expect.stringContaining("You can't join")]);
  });

  it.each([
    ["the account that is here now is turned off", () => refusal("SETUP_ACTOR_DISABLED"), "This account is turned off"],
    ["the part is not built", () => Response.json({ code: "not_ready", message: "Not ready." }, { status: 503 }), "Not ready."],
  ])("is not told that they joined when %s", async (_, answers, there) => {
    const page = await open({ signedIn: true });
    server.onRead = async () => answers();
    await send(page);
    expect(visible(page)).toContain(there);
    expect(visible(page)).not.toContain("You've joined Terroir.");
  });

  it("is told to the person who joined, also when the page can't be read again", async () => {
    const page = await open({ signedIn: true });
    server.onRead = lost;
    await send(page);
    expect(said(page)).toEqual(["You've joined Terroir.", expect.stringContaining("Check the connection")]);
  });

  /** The shell reads who is here too, on every page. */
  function Shell() { useSignedInAccount(); return <JoinPage />; }
  it("is told to someone else also when the shell finds out first that they are here", async () => {
    await signIn();
    const page = await mount(<Shell />);
    fill(page, FILLED);
    await signIn();
    const slow = later();
    server.onRead = async (reply) => { await slow.wait; return reply(); };
    await send(page);
    await slow.release();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([PEOPLE_REFUSALS.ACCOUNT_CHANGED.message]);
  });

  it.each([
    ["the page is told", true, sessionChanged], ["they come back to the tab", true, backToTab],
    ["the page is told, and nobody had read who is here", false, sessionChanged], ["they come back to the tab, and nobody had read who is here", false, backToTab],
  ] as const)("never reaches a third person: %s", async (_, answered, finds) => {
    const page = await open({ signedIn: false });
    await signIn();
    if (!answered) server.onRead = lost;
    await send(page);
    expect(said(page)[0]).toBe(PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message);
    server.onRead = (reply) => reply();
    await signIn();
    await finds();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([]);
  });

  it.each([["the page is told", sessionChanged], ["they come back to the tab", backToTab]])("goes when an account was turned off and someone else signs in: %s", async (_, finds) => {
    server.onRead = async () => refusal("SETUP_ACTOR_DISABLED");
    const page = await open({ signedIn: true });
    expect(visible(page)).toContain("This account is turned off");
    server.onRead = () => new Promise(() => {});
    await signIn();
    await finds();
    expect(visible(page)).not.toContain("This account is turned off");
  });

  it("leaves the other tabs of the one who is signed in alone, because nothing changed for them", async () => {
    const page = await open({ signedIn: false });
    await signIn();
    const before = sessionCount();
    await send(page);
    expect(said(page)).toEqual([PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message]);
    expect(sessionCount()).toBe(before);
  });

  it("goes when a visitor who was already signed in signs out", async () => {
    const page = await open({ signedIn: false });
    await signIn();
    await send(page);
    expect(said(page)).toEqual([PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message]);
    server.account = null;
    await sessionChanged();
    expect(field(page, "email").value).toBe("");
    expect(said(page)).toEqual([]);
  });

  it("is never the answer to what someone before them sent", async () => {
    const page = await open({ signedIn: true });
    const answer = later();
    server.onSend = async (reply) => { const done = await reply(); await answer.wait; return done; };
    await send(page);
    await signIn();
    await sessionChanged();
    await answer.release();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([]);
  });

  it.each([["joined", (reply: () => Promise<Response>) => reply()], ["someone else", async () => refusal("ACCOUNT_CHANGED")]])("stays unsaid also while nothing else would take it away: %s", async (_, says) => {
    const page = await open({ signedIn: true });
    const answer = later();
    server.onSend = async (reply) => { const done = await says(reply); await answer.wait; return done; };
    await send(page);
    await signIn();
    await sessionChanged();
    // The next read would remove the line, so it does not answer.
    server.onRead = () => new Promise(() => {});
    await answer.release();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([]);
  });

  it("does not take the focus back when the connection returns", async () => {
    const other = document.body.appendChild(document.createElement("input"));
    const page = await open({ signedIn: false });
    await signIn();
    server.onRead = lost;
    await send(page);
    expect(document.activeElement?.textContent).toBe(PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message);
    other.focus();
    server.onRead = (reply) => reply();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("is there, with the focus, while the page asks who is here now, and goes with the one who read it", async () => {
    const page = await open({ signedIn: true });
    await signIn();
    server.onRead = () => new Promise(() => {});
    await send(page);
    expect(said(page)).toEqual([PEOPLE_REFUSALS.ACCOUNT_CHANGED.message, "Checking who is signed in…"]);
    expect(document.activeElement?.textContent).toBe(PEOPLE_REFUSALS.ACCOUNT_CHANGED.message);
    server.onRead = (reply) => reply();
    await backToTab();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(said(page)).toEqual([]);
  });

  it("keeps the focus while the page asks again because the connection is back", async () => {
    const page = await open({ signedIn: true });
    await signIn();
    server.onRead = lost;
    await send(page);
    const line = document.activeElement;
    expect(line?.textContent).toBe(PEOPLE_REFUSALS.ACCOUNT_CHANGED.message);
    const read = later();
    server.onRead = async (reply) => { await read.wait; return reply(); };
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect([said(page).at(-1), document.activeElement]).toEqual(["Checking who is signed in…", line]);
    await read.release();
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(document.activeElement).toBe(line);
  });

  it.each([
    ["nobody is signed in any more", () => { server.account = null; server.onRead = (reply) => reply(); }, "Email"],
    ["the part is not built", () => { server.onRead = async () => Response.json({ code: "not_ready", message: "Not ready." }, { status: 503 }); }, "Not ready."],
  ])("says also why the form is gone, and keeps the focus, when %s", async (_, answers, there) => {
    const page = await open({ signedIn: true });
    await signIn();
    const read = later();
    server.onRead = async (reply) => { await read.wait; answers(); return server.onRead(reply); };
    await send(page);
    await read.release();
    expect(visible(page)).toContain(there);
    expect(said(page)).toEqual([NOT_SAVED]);
    expect(document.activeElement?.textContent).toBe(said(page)[0]);
  });

  it("tells nobody that they joined when they are signed out by then", async () => {
    const page = await open({ signedIn: true });
    server.onSend = async (reply) => { const done = await reply(); server.account = null; return done; };
    await send(page);
    expect(field(page, "email")).toBeTruthy();
    expect(said(page)).toEqual([]);
  });

  it("goes on in the page, and not at the top of the shell, after Try again", async () => {
    const content = document.body.appendChild(Object.assign(document.createElement("div"), { id: "pilot-content", tabIndex: -1 }));
    for (const signedIn of [true, false]) {
      server.onRead = lost;
      if (signedIn) await signIn(); else server.account = null;
      const page = await mount(<JoinPage />);
      act(() => button(page, "Try again").focus());
      server.onRead = (reply) => reply();
      await click(button(page, "Try again"));
      expect([field(page, "handle") !== null, document.activeElement]).toEqual([true, content]);
      // Once: a later change of the page leaves the focus where it is.
      content.blur();
      await sessionChanged();
      expect([field(page, "handle") !== null, document.activeElement]).toEqual([true, document.body]);
      await cleanup();
    }
    // Not when they went on to something else, or had nothing in hand when the connection came back.
    const other = document.body.appendChild(document.createElement("input"));
    for (const went of [false, true]) {
      server.onRead = lost;
      const page = await mount(<JoinPage />), read = later();
      act(() => { if (went) button(page, "Try again").focus(); });
      server.onRead = async (reply) => { await read.wait; return reply(); };
      await act(async () => { window.dispatchEvent(new Event("online")); });
      expect([said(page), document.activeElement]).toEqual([["Checking who is signed in…"], document.body]);
      if (went) act(() => other.focus());
      await read.release();
      expect([field(page, "handle") !== null, document.activeElement]).toEqual([true, went ? other : document.body]);
      await cleanup();
    }
    other.remove();
    content.remove();
  });

  it("leaves the focus alone later when Try again was pressed on a page that stayed", async () => {
    const content = document.body.appendChild(Object.assign(document.createElement("div"), { id: "pilot-content", tabIndex: -1 }));
    const page = await open({ signedIn: true });
    server.onRead = lost;
    await backToTab();
    act(() => button(page, "Try again").focus());
    server.onRead = (reply) => reply();
    await click(button(page, "Try again"));
    expect(field(page, "handle").value).toBe(FILLED.handle);
    act(() => (document.activeElement as HTMLElement).blur());
    await sessionChanged();
    expect([field(page, "handle") !== null, document.activeElement]).toEqual([true, document.body]);
    content.remove();
  });

  it("takes the focus once, and not again on each return to the tab", async () => {
    await signIn();
    const page = await mount(<Anyone />);
    await click(button(page, "Do it"));
    expect(document.activeElement?.textContent).toBe("Done.");
    act(() => button(page, "Do it").focus());
    await backToTab();
    expect([said(page), document.activeElement]).toEqual([["Done."], button(page, "Do it")]);
  });
});

describe("a request", () => {
  it("can be sent again after the page was left in the middle of one", async () => {
    const page = await open({ signedIn: false });
    server.onSend = () => new Promise(() => {});
    await send(page);
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect(button(page, "Create my account").disabled).toBe(false);
    server.onSend = (reply) => reply();
    fill(page, FILLED);
    await send(page);
    expect(visible(page)).toContain("Now sign in");
  });

  it("ends by itself when nothing answers, and never follows a redirect with a password", async () => {
    const end = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(end.signal);
    const page = await open({ signedIn: false });
    server.onSend = () => new Promise(() => {});
    await send(page);
    await act(async () => { end.abort(new DOMException("Too late", "TimeoutError")); });
    expect(said(page).join()).toMatch(/we don't know if your account was made/);
    expect(button(page, "Create my account").disabled).toBe(false);
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST")![1]).toMatchObject({ redirect: "error" });
  });

  it("offers to try again when someone else signs in and there is no answer about them", async () => {
    const page = await open({ signedIn: true });
    server.onRead = lost;
    await sessionChanged();
    expect(button(page, "Try again")).toBeTruthy();
  });
});
