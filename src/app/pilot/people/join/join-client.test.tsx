import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NEW_PROFILE_AUDIENCE, PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, field, fill as fillIn, installPeopleServer, later, refusal, send, server, sessionChanged, visible, words } from "../people.test-helper";
import JoinPage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));

installPeopleServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const EMAIL = "ada@example.test", PASSWORD = "an invented password";
const FILLED = { email: EMAIL, password: PASSWORD, passwordAgain: PASSWORD, handle: "cellar_door", displayName: "Ada Example", country: "PT", oldEnough: true, agreed: true };
const alertOf = (page: Element) => [...page.querySelectorAll('[role="alert"]')].find((one) => !one.closest("[hidden]"))?.textContent ?? null;
const headings = (page: Element) => [...page.querySelectorAll("h1, h2, h3")].filter((one) => !one.closest("[hidden]")).map((one) => one.textContent);

/** Fills in what the form on screen asks for. `changes` are the test's own answers. */
const fill = (page: Element, changes: Partial<Record<keyof typeof FILLED, string | boolean>> = {}) => fillIn(page, { ...FILLED, ...changes });
const open = () => mount(<JoinPage />);
async function openSignedIn(account: Parameters<typeof server.world.addAccount>[0] = { marked: true }) {
  server.account = await server.world.addAccount({ email: EMAIL, password: PASSWORD, ...account });
  return open();
}
/** Joins outside the page, as another tab or another person would. */
async function joinElsewhere(accountId: string, handle: string) {
  const joined = await server.world.reader(accountId).run({
    version: 1, kind: "join", accountId, operationKey: crypto.randomUUID(), handle, displayName: "Ada Example",
    age: { oldEnough: true, ruleVersion: "age-1", country: "ES" }, consent: { agreed: true, version: "membership-test-1" },
  });
  expect(joined.ok).toBe(true);
}
async function stored() {
  const result = await server.world.reader(server.account).read({ view: "me" });
  return result.ok ? result.value : null;
}

describe("a visitor", () => {
  it("makes an account, is not signed in by it, and finds a followers-only profile after signing in", async () => {
    const page = await open();
    expect(headings(page)).toEqual(["Join Terroir", "Your account", "Your profile", "Your age and the terms", "Member terms (test build)"]);
    const signInLink = () => page.querySelector("a")!.getAttribute("href");
    expect(signInLink()).toBe("/login?next=%2Fpilot%2Fpeople%2Fjoin");
    fill(page, { email: ` ${EMAIL.toUpperCase()} `, handle: "@Cellar_Door" });
    await send(page);
    expect(server.sent).toEqual([{
      version: 1, kind: "create_account", email: EMAIL, password: PASSWORD, handle: "cellar_door", displayName: "Ada Example",
      age: { oldEnough: true, ruleVersion: "age-1", country: "PT" }, consent: { agreed: true, version: "membership-test-1" },
    }]);
    expect(headings(page)).toEqual(["Join Terroir", "Now sign in"]);
    expect(document.activeElement?.textContent).toBe("Now sign in");
    expect(signInLink()).toBe("/login?next=%2Fpilot%2Fpeople%2Fjoin");
    server.account = await server.world.signIn(EMAIL, PASSWORD);
    expect(await stored()).toMatchObject({ state: "joined", profile: { handle: "cellar_door", audience: NEW_PROFILE_AUDIENCE } });
  });

  it("reads the same words for a new email, a used one and a handle that is taken", async () => {
    await server.world.addAccount({ email: "used@example.test" });
    const seen = new Set<string>();
    for (const [email, handle] of [["one@example.test", "first_one"], ["used@example.test", "second_one"], ["two@example.test", "first_one"]]) {
      const page = await open();
      fill(page, { email, handle });
      await send(page);
      seen.add(visible(page).replace(email, "EMAIL"));
      await cleanup();
    }
    expect(seen.size).toBe(1);
    expect([...seen][0]).toContain("Use EMAIL and the password you just chose.");
    expect([...seen][0]).not.toMatch(/created|is ready|in use/i);
  });

  it("is told about each field in its own words, starts with nothing ticked, and sends nothing until all are right", async () => {
    const page = await open();
    expect([field(page, "oldEnough").checked, field(page, "agreed").checked, field(page, "country").value]).toEqual([false, false, ""]);
    await send(page);
    expect(document.activeElement).toBe(field(page, "email"));
    expect(alertOf(page)).toBe("Nothing was sent. Check the fields marked above.");
    for (const name of Object.keys(FILLED)) expect(page.querySelector(`label[for="${CSS.escape(field(page, name).id)}"]`)?.textContent, name).toBeTruthy();
    expect(words(page, "country")).toContain("Only you can see this.");
    for (const name of ["email", "password", "handle", "displayName", "country", "oldEnough", "agreed"]) expect(field(page, name).getAttribute("aria-invalid"), name).toBe("true");
    const cases: [Parameters<typeof fill>[1], string, RegExp][] = [
      [{ email: "ada@" }, "email", /Enter your email address/], [{ password: "short" }, "password", /Use at least 8 characters\. Use at least 8/],
      [{ password: "é".repeat(40) }, "password", /too long/], [{ passwordAgain: "another one" }, "passwordAgain", /don't match/],
      [{ handle: "no" }, "handle", /Use 3 to 30/], [{ handle: "ends_" }, "handle", /don't end with an underscore/],
      [{ handle: "terroir_team" }, "handle", /That handle can't be used/], [{ displayName: "  " }, "displayName", /Type the name/],
      [{ displayName: "@ada" }, "displayName", /can't be used/], [{ displayName: "Former member" }, "displayName", /can't be used/], [{ displayName: "Ada\u200bExample" }, "displayName", /hidden character/],
      [{ country: "" }, "country", /Choose the country/], [{ oldEnough: false }, "oldEnough", /only for people who are 21 or older/], [{ agreed: false }, "agreed", /Tick this if you agree/],
    ];
    for (const [change, name, said] of cases) {
      fill(page, change);
      await send(page);
      expect(words(page, name), name).toMatch(said);
      expect(page.querySelectorAll("[aria-invalid]"), name).toHaveLength(1);
      expect(document.activeElement, name).toBe(field(page, name));
    }
    expect(server.sent).toEqual([]);
  });

  it("is told again when the same thing is still wrong, by a new line that is read out", async () => {
    const page = await open();
    const check = async () => {
      fill(page, { email: "ada@" });
      await send(page);
      expect(alertOf(page)).toBe("Nothing was sent. Check the fields marked above.");
      return page.querySelector('[role="alert"]');
    };
    const first = await check();
    expect(await check()).not.toBe(first);
  });

  it("sends one form for two presses, holds the page meanwhile, and keeps what was typed when no answer comes", async () => {
    const page = await open();
    const answer = later();
    server.onSend = async () => { await answer.wait; throw new TypeError("offline"); };
    fill(page);
    await send(page, 2);
    expect(server.sent).toHaveLength(1);
    expect(button(page, "Creating your account…").disabled).toBe(true);
    let left = true;
    await act(async () => { left = window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true, detail: { destination: "/pilot" } })); });
    expect(left).toBe(false);
    expect(alertOf(page)).toMatch(/still being sent/);
    await answer.release();
    expect(alertOf(page)).toMatch(/we don't know if your account was made/);
    expect(field(page, "password").value).toBe(PASSWORD);
    server.onSend = (reply) => reply();
    await send(page);
    expect(headings(page)).toContain("Now sign in");
  });

  it("gets the server's words for a refusal, and the app's own when its gate stops the request", async () => {
    const page = await open();
    fill(page);
    const answers: [() => Response, string | RegExp][] = [
      [() => refusal("PEOPLE_TOO_MANY_ATTEMPTS"), PEOPLE_REFUSALS.PEOPLE_TOO_MANY_ATTEMPTS.message],
      [() => refusal("PEOPLE_RULES_CHANGED"), PEOPLE_REFUSALS.PEOPLE_RULES_CHANGED.message],
      [() => Response.json({ code: "SAFETY_NOT_OPEN", message: "Joining is closed for now." }, { status: 503 }), "Joining is closed for now."],
      [() => Response.json({ message: "Request not allowed." }, { status: 403 }), /The app refused this request/],
      [() => new Response("Bad gateway", { status: 502 }), /we don't know if your account was made/],
      [() => Response.json({ version: 1, kind: "create_account", next: "somewhere" }), /we don't know if your account was made/],
    ];
    for (const [reply, said] of answers) {
      server.onSend = async () => reply();
      await send(page);
      expect(alertOf(page)).toMatch(said);
      expect(field(page, "email").value).toBe(EMAIL);
    }
    act(() => (document.activeElement as HTMLElement).blur());
    server.onSend = async () => refusal("PEOPLE_TOO_MANY_ATTEMPTS");
    await send(page);
    expect(document.activeElement).toBe(button(page, "Create my account"));
    server.onSend = async () => refusal("PEOPLE_HANDLE_RESERVED");
    await send(page);
    expect(document.activeElement).toBe(field(page, "handle"));
    expect(words(page, "handle")).toContain(PEOPLE_REFUSALS.PEOPLE_HANDLE_RESERVED.message);
  });

  it("keeps the form through a return to the tab, and empties it when the page is left", async () => {
    const page = await open();
    fill(page);
    await backToTab();
    server.onRead = async () => { throw new TypeError("offline"); };
    await backToTab();
    expect(field(page, "email").value).toBe(EMAIL);
    const answer = later();
    server.onSend = async (reply) => { await answer.wait; return reply(); };
    await send(page);
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    expect([field(page, "email").value, field(page, "password").value, field(page, "agreed").checked]).toEqual(["", "", false]);
    await answer.release();
    expect(visible(page)).not.toContain(EMAIL);
    expect(headings(page)).not.toContain("Now sign in");
  });

  it("sees the passwords only when they ask, and can start again with another email", async () => {
    const page = await open();
    expect(field(page, "password").type).toBe("password");
    await click([...page.querySelectorAll("label")].find((label) => label.textContent === "Show passwords")!.querySelector("input")!);
    expect([field(page, "password").type, field(page, "passwordAgain").type]).toEqual(["text", "text"]);
    fill(page);
    await send(page);
    await click(button(page, "Use another email"));
    expect([field(page, "email").value, field(page, "password").value, field(page, "password").type]).toEqual(["", "", "password"]);
    expect(document.activeElement).toBe(field(page, "email"));
  });

  it("who has signed in from another tab gets the form for that account, with nothing of the old one", async () => {
    const page = await open();
    fill(page);
    server.account = await server.world.addAccount({ marked: true });
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message);
    expect(field(page, "email")).toBeNull();
    expect(field(page, "handle").value).toBe("");
    expect(visible(page)).toContain("Joining isn't finished for this account.");
    expect(document.activeElement?.textContent).toBe(PEOPLE_REFUSALS.PEOPLE_ALREADY_SIGNED_IN.message);
  });

  it("who started joining before can delete that account instead, and nobody else is offered that", async () => {
    for (const marked of [true, false]) {
      const page = await openSignedIn({ marked });
      const link = [...page.querySelectorAll("a")].find((one) => one.textContent === "Delete this account instead");
      expect(link?.getAttribute("href")).toBe(marked ? "/pilot/people/me" : undefined);
      await cleanup();
    }
  });
});

describe("someone signed in", () => {
  it("finishes an interrupted joining without the email and password", async () => {
    const page = await openSignedIn();
    expect([field(page, "email"), field(page, "password")]).toEqual([null, null]);
    fill(page);
    await send(page);
    expect(server.sent).toMatchObject([{ kind: "join", accountId: server.account, handle: "cellar_door" }]);
    expect(await stored()).toMatchObject({ state: "joined" });
    expect(visible(page)).toContain("You've joined Terroir.");
    expect(document.activeElement?.textContent).toBe("Welcome, Ada Example");
    expect([...page.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/pilot", "/pilot/people/me"]);
  });

  it("with a restaurant account is told that the restaurant stays as it is", async () => {
    const page = await openSignedIn({ restaurant: true });
    expect(visible(page)).toContain("Your restaurant and your access to it stay as they are.");
    expect(page.querySelector('a[href*="setup"]')).toBeNull();
  });

  it("picks another handle when the first is taken, and keeps the rest of the form", async () => {
    await joinElsewhere(await server.world.addAccount(), "cellar_door");
    const page = await openSignedIn();
    fill(page);
    await send(page);
    expect(document.activeElement).toBe(field(page, "handle"));
    expect(words(page, "handle")).toContain("Someone else has that handle. Try another.");
    expect(alertOf(page)).toBe("Nothing was saved. Check the handle.");
    expect([field(page, "displayName").value, field(page, "agreed").checked]).toEqual(["Ada Example", true]);
    field(page, "handle").value = "cellar_two";
    await send(page);
    expect(await stored()).toMatchObject({ state: "joined", profile: { handle: "cellar_two" } });
  });

  it("sees whose account joins, and can sign out first", async () => {
    const page = await openSignedIn();
    expect(visible(page)).toContain(`Signed in as ${EMAIL}`);
    expect(page.querySelector('a[href="/pilot/account"]')!.textContent).toBe("Not you? Sign out first");
    await cleanup();
    server.email = null;
    const unnamed = await open();
    expect(visible(unnamed)).toContain("We can't show which account is signed in right now.");
    server.email = EMAIL;
    await click(button(unnamed, "Show the account"));
    expect(document.activeElement?.textContent).toBe(`Signed in as ${EMAIL}`);
  });

  it("is named again by the same Try again that brings back the form", async () => {
    const page = await openSignedIn();
    server.onRead = async () => { throw new TypeError("offline"); };
    server.email = null;
    await backToTab();
    server.onRead = (reply) => reply();
    server.email = EMAIL;
    await click(button(page, "Try again"));
    expect(visible(page)).toContain(`Signed in as ${EMAIL}`);
  });

  it("whose sign-in ended meanwhile can sign in again from the refusal, and keeps the form", async () => {
    const page = await openSignedIn();
    fill(page);
    server.account = null;
    await send(page);
    expect(alertOf(page)).toContain("Sign in again to continue.");
    expect(page.querySelector('[role="alert"] a')!.getAttribute("href")).toBe("/login?next=%2Fpilot%2Fpeople%2Fjoin");
    expect(field(page, "handle").value).toBe("cellar_door");
  });

  it("with an account that is turned off is told so, and can sign out", async () => {
    server.onRead = async () => refusal("SETUP_ACTOR_DISABLED");
    const page = await openSignedIn();
    expect(visible(page)).toContain("This account is turned off");
    expect(page.querySelector("button, form")).toBeNull();
    expect(page.querySelector("a")!.getAttribute("href")).toBe("/pilot/account");
  });

  it("sends the same form with the same key after a lost answer, and a changed one with a new key", async () => {
    const page = await openSignedIn();
    fill(page);
    server.onSend = async () => { throw new TypeError("offline"); };
    await send(page);
    expect(alertOf(page)).toMatch(/we don't know if this was saved/);
    await send(page);
    field(page, "displayName").value = "Bo Example";
    server.onSend = async (reply) => { await reply(); throw new TypeError("offline"); };
    await send(page);
    server.onSend = (reply) => reply();
    await send(page);
    const keys = server.sent.map((command) => (command as { operationKey: string }).operationKey);
    expect([keys[1] === keys[0], keys[2] === keys[0], keys[3] === keys[2]]).toEqual([true, false, true]);
    expect(headings(page)).toContain("Welcome, Bo Example");
    expect(visible(page)).toContain("You've joined Terroir.");
  });

  it("is told that nothing was saved when the account had already joined in another tab", async () => {
    const page = await openSignedIn();
    fill(page, { handle: "second_try" });
    await joinElsewhere(server.account!, "first_try");
    await send(page);
    expect(visible(page)).toContain("You had already joined, so nothing in this form was saved.");
    expect(visible(page)).toContain("@first_try");
  });

  it("never meets another person's form: it is hidden on a return to the tab, and starts over for someone else", async () => {
    const page = await openSignedIn();
    fill(page);
    const answer = later();
    server.onRead = async (reply) => { await answer.wait; return reply(); };
    await backToTab();
    expect(visible(page)).not.toContain("Your profile");
    await answer.release();
    expect(field(page, "handle").value).toBe("cellar_door");

    server.account = await server.world.addAccount({ marked: true });
    await send(page);
    expect(alertOf(page)).toBe(PEOPLE_REFUSALS.ACCOUNT_CHANGED.message);
    expect(field(page, "handle").value).toBe("");
    expect(await stored()).toMatchObject({ state: "not_joined" });
  });

  it("keeps the typing when a check gets no answer, and can clear it", async () => {
    const page = await openSignedIn();
    fill(page);
    server.onRead = async () => { throw new TypeError("offline"); };
    await backToTab();
    expect(alertOf(page)).toMatch(/Anything you typed is still here/);
    await click(button(page, "Clear what I typed"));
    server.onRead = (reply) => reply();
    await click(button(page, "Try again"));
    expect([field(page, "handle").value, field(page, "oldEnough").checked]).toEqual(["", false]);
  });

  it("who has joined has typed nothing, so there is nothing to clear", async () => {
    server.account = await server.world.addAccount({ marked: true });
    await joinElsewhere(server.account, "cellar_door");
    const page = await open();
    server.onRead = async () => { throw new TypeError("offline"); };
    await backToTab();
    expect(button(page, "Try again")).toBeTruthy();
    expect(button(page, "Clear what I typed")).toBeUndefined();
  });

  it("who signs out elsewhere leaves nothing behind", async () => {
    const page = await openSignedIn();
    fill(page);
    server.account = null;
    await sessionChanged();
    expect(headings(page)).toContain("Your account");
    expect(field(page, "handle").value).toBe("");
  });

  it("who has joined already is welcomed, with no form, and the page takes no focus by itself", async () => {
    server.account = await server.world.addAccount();
    await joinElsewhere(server.account, "cellar_door");
    const page = await open();
    expect(headings(page)).toEqual(["Join Terroir", "Welcome, Ada Example"]);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("the page", () => {
  it("says that this part is not ready, without a button that can't help", async () => {
    server.onRead = async () => Response.json({ code: "not_ready", message: "This part of Terroir is not ready yet." }, { status: 503 });
    const page = await open();
    expect(visible(page)).toContain("This part of Terroir is not ready yet.");
    expect(page.querySelector("button, form")).toBeNull();
  });

  it("offers to try again when it can't tell who is here, and tries by itself when the connection returns", async () => {
    server.onRead = async () => new Response("Bad gateway", { status: 502 });
    const page = await open();
    expect(alertOf(page)).toBe("Terroir can't answer right now. Try again in a moment.");
    await click(button(page, "Try again"));
    expect(alertOf(page)).not.toBeNull();
    server.onRead = (reply) => reply();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(headings(page)).toContain("Your account");
  });

  it("has one red button and 44 px targets, and asks for no birth date", async () => {
    const page = await open();
    expect(page.querySelectorAll('[data-tone="primary"]')).toHaveLength(1);
    for (const control of page.querySelectorAll("a, button, select, input")) {
      const sized = control.getAttribute("type") === "checkbox" ? control.closest("label")! : control;
      expect(sized.className, control.outerHTML).toMatch(/(?:^| )min-h-(?:11|12)(?: |$)/);
    }
    expect(page.querySelector('input[type="date"]')).toBeNull();
    expect(visible(page)).not.toMatch(/birth/i);
    expect(page.querySelector("form")!.getAttribute("method")).toBe("post");
  });
});
