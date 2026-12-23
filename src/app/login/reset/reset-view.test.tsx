import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as navigation from "@/lib/pilot/navigation-events";
import { ResetView, resetMetadata } from "./reset-view";

const TOKEN = "synthetic_hash_0123456789";
const PASSWORD = "synthetic-new-password";
const API = "/api/pilot/session/recovery/password";
let root: Root;
let container: HTMLElement;
let fetch: ReturnType<typeof vi.fn>;
let reload: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(address = `#token_hash=${TOKEN}`) {
  window.history.replaceState(null, "", `/login/reset${address}`);
  await act(async () => root.render(<ResetView />));
}
function type(password: string, confirm: string) {
  container.querySelector<HTMLInputElement>('[name="password"]')!.value = password;
  container.querySelector<HTMLInputElement>('[name="confirm"]')!.value = confirm;
}
async function save(answer?: Response, password = PASSWORD, confirm = password) {
  if (answer) fetch.mockResolvedValueOnce(answer);
  type(password, confirm);
  await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
const pageEvent = (type: string, persisted: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event(type), { persisted })); });
const heading = () => container.querySelector("h1")!.textContent;
const alert = () => container.querySelector('[role="alert"]')?.textContent;
const refusal = (code: string, status: number) => Response.json({ code, message: "server words" }, { status });
const address = () => window.location.pathname + window.location.search + window.location.hash;

describe("the page an emailed link opens", () => {
  it("shows the password form at once, calls nothing, and tells no other site its address", async () => {
    await open();
    expect(fetch).not.toHaveBeenCalled();
    expect(heading()).toBe("Choose a new password");
    expect(container.querySelector("form")!.getAttribute("method")).toBe("post");
    expect(resetMetadata.referrer).toBe("no-referrer");
  });

  it("keeps a valid link when the page's effects run twice, as React Strict Mode does in development", async () => {
    window.history.replaceState(null, "", `/login/reset#token_hash=${TOKEN}`);
    await act(async () => root.render(<StrictMode><ResetView /></StrictMode>));
    expect(heading()).toBe("Choose a new password");
  });

  it("promises only what the server confirms: it does not say every device is signed out", async () => {
    await open();
    expect(container.textContent).not.toMatch(/everywhere/i);
    expect(container.textContent).toContain("can keep some access for up to an hour");
  });

  it("takes the token out of the address", async () => {
    await open();
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(address()).toBe("/login/reset");
  });

  it.each([["no link", ""], ["two links", `#token_hash=${TOKEN}&token_hash=${TOKEN}`], ["a token of the wrong shape", "#token_hash=short"]])("sends someone with %s to ask for a new one", async (_name, hash) => {
    await open(hash);
    expect(heading()).toBe("Open the link in your email");
    expect(container.querySelector('a[href="/login/forgot"]')).not.toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });
});

describe("saving", () => {
  it("sends the link and the password in one request, then says the password is changed", async () => {
    const announced = vi.spyOn(navigation, "announcePilotSessionChange");
    await open();
    await save(Response.json({ changed: true, signedOut: true }));
    expect(fetch).toHaveBeenCalledExactlyOnceWith(API, expect.objectContaining({ method: "POST", body: JSON.stringify({ tokenHash: TOKEN, password: PASSWORD, confirm: PASSWORD }) }));
    expect(heading()).toBe("Your password is changed");
    expect(container.querySelector('a[href="/login"]')).not.toBeNull();
    expect(announced).toHaveBeenCalledOnce();
  });

  it("says how to end the other devices when it could not", async () => {
    await open();
    await save(Response.json({ changed: true, signedOut: false }));
    expect(container.textContent).toContain("open Account and choose “Sign out on every device”");
  });

  it("checks the two passwords before it asks anything, and keeps the link for another try", async () => {
    await open();
    await save(undefined, PASSWORD, "another-password");
    expect(fetch).not.toHaveBeenCalled();
    expect(alert()).toContain("don't match");
    await save(Response.json({ changed: true, signedOut: true }));
    expect(heading()).toBe("Your password is changed");
  });

  it.each([["too many tries", refusal("TOO_MANY", 429)], ["no answer", refusal("UNAVAILABLE", 503)]])("keeps the form and the link after %s", async (_name, answer) => {
    await open();
    await save(answer);
    expect(heading()).toBe("Choose a new password");
    expect(alert()).toBeDefined();
    fetch.mockClear();
    await save(Response.json({ changed: true, signedOut: true }));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([["a link already used", refusal("LINK_INVALID", 410)], ["a weak password", refusal("PASSWORD_WEAK", 422)], ["a change it could not confirm", refusal("PASSWORD_UNCONFIRMED", 503)]])("asks for a new link after %s, and will not send the old one again", async (_name, answer) => {
    await open();
    await save(answer);
    expect(container.querySelector('a[href="/login/forgot"]')).not.toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([["the password it already has", refusal("PASSWORD_SAME", 422)], ["a change it could not confirm", refusal("PASSWORD_UNCONFIRMED", 503)], ["a blocked account", refusal("ACCOUNT_BLOCKED", 403)]])("offers signing in first after %s", async (_name, answer) => {
    await open();
    await save(answer);
    expect(heading()).not.toBe("You need a new link");
    expect(container.querySelector("a")!.getAttribute("href")).toBe("/login");
  });

  it("tells someone who typed the password they already have to sign in with it", async () => {
    await open();
    await save(refusal("PASSWORD_SAME", 422));
    expect(heading()).toBe("Sign in with that password");
    expect([...container.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["Sign in", "Ask for a new link"]);
    expect(container.querySelector("a")!.className).toContain("bg-primary");
  });

  it("offers a new link beside the form when it can't tell whether this one still works, and not after a typing slip", async () => {
    await open();
    const newLink = () => container.querySelector('form ~ div a[href="/login/forgot"]');
    await save(refusal("UNAVAILABLE", 503));
    expect(container.querySelector("form")).not.toBeNull();
    expect(newLink()).not.toBeNull();
    await save(undefined, "short");
    expect(newLink()).toBeNull();
  });

  it("asks other windows to look again when it could not tell whether the password changed", async () => {
    const recheck = vi.spyOn(navigation, "askOtherTabsToRecheck");
    await open();
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    await save();
    expect(recheck).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("couldn't confirm");
  });
});

describe("a page that is left", () => {
  it("has forgotten the link once it is left, so the form cannot spend it", async () => {
    await open();
    await pageEvent("pagehide", false);
    await save();
    expect(fetch).not.toHaveBeenCalled();
    expect(heading()).toBe("Open the link in your email");
  });

  it("clears what was typed and what was said when it is left", async () => {
    await open();
    await save(undefined, PASSWORD, "another-password");
    expect(alert()).toContain("don't match");
    await pageEvent("pagehide", true);
    expect([...container.querySelectorAll("input")].map((input) => input.value)).toEqual(["", ""]);
    expect(alert()).toBeUndefined();
  });

  it("loads again, with nothing on it, when the browser brings it back from its memory", async () => {
    await open();
    await pageEvent("pagehide", true);
    await pageEvent("pageshow", true);
    expect(reload).toHaveBeenCalledOnce();
    expect(container.querySelector("form")).toBeNull();
  });

  it("does not load again when it opens as usual", async () => {
    await open();
    await pageEvent("pageshow", false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("starts over for another link that is pasted into it", async () => {
    await open();
    window.location.hash = `#token_hash=${TOKEN}`;
    await act(async () => { window.dispatchEvent(new Event("hashchange")); });
    expect(reload).toHaveBeenCalled();
  });
});
