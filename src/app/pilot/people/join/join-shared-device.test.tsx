import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { sessionCount } from "@/lib/pilot/page-account";
import { cleanup, click, mount } from "@/test/render";
import { useSignedInAccount } from "../../account/use-signed-in-account";
import { backToTab, button, field, fill, installPeopleServer, later, refusal, said, send, server, sessionChanged, visible } from "../people.test-helper";
import JoinPage from "./page";

/** A tablet that several people use: what one of them typed, sent or was told never reaches the next. */
vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const PASSWORD = "an invented password";
const FILLED = { email: "ada@example.test", password: PASSWORD, passwordAgain: PASSWORD, handle: "cellar_door", displayName: "Ada Example", country: "PT", oldEnough: true, agreed: true };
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

  it("takes the focus once, and not again on each return to the tab", async () => {
    const page = await open({ signedIn: false });
    await signIn();
    await send(page);
    expect(document.activeElement?.textContent).toBe(PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message);
    act(() => field(page, "handle").focus());
    await backToTab();
    expect(document.activeElement).toBe(field(page, "handle"));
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
