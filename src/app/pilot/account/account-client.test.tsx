import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange } from "@/lib/pilot/navigation-events";
import { confirmedAccountId } from "@/lib/pilot/page-account";
import { pauseReads } from "@/lib/pilot/read-fetch";
import { AccountScreen } from "./account-screen";

type Answer = () => Response | Promise<Response>;
const person = (accountId: string, email: string | null): Answer => () => Response.json({ accountId, email });
const status = (code: number, body: unknown = null): Answer => () => body === null ? new Response(null, { status: code }) : Response.json(body, { status: code });
let answers: { account: Answer; password: Answer; signOut: Answer };
let sent: { url: string; method: string; body?: unknown }[];
let leave: ReturnType<typeof vi.spyOn>;
const roots: Root[] = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.dispatchEvent(new Event("terroir:session-changed"));
  sent = [];
  answers = { account: person("a1", "first@example.test"), password: status(200, { changed: true, otherDevicesSignedOut: true }), signOut: status(204) };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method) return answers.account();
    sent.push({ url, method: init.method, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return init.method === "DELETE" ? answers.signOut() : answers.password();
  }));
  leave = vi.spyOn(window.location, "assign").mockImplementation(() => {});
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<AccountScreen />));
  return container;
}
const field = (container: HTMLElement, name: string) => container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const button = (container: HTMLElement, text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent === text)!;
const alertText = (container: HTMLElement) => container.querySelector('[role="alert"]')?.textContent ?? null;
function type(container: HTMLElement, current = "old-password", next = "a-new-password", again = next) {
  field(container, "currentPassword").value = current; field(container, "newPassword").value = next; field(container, "confirmation").value = again;
}
const submit = (container: HTMLElement) => act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const cameBack = () => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });

describe("the account page", () => {
  it("shows who is signed in and labels every field for a password manager", async () => {
    const container = await mount();
    expect(container.querySelector('[data-testid="account-email"]')?.textContent).toBe("first@example.test");
    expect(field(container, "username").value).toBe("first@example.test");
    expect(["currentPassword", "newPassword", "confirmation"].map((name) => [field(container, name).type, field(container, name).autocomplete, field(container, name).labels?.[0]?.textContent]))
      .toEqual([["password", "current-password", "Current password"], ["password", "new-password", "New password"], ["password", "new-password", "New password again"]]);
  });

  it("offers sign-in when signed out, and sign-out when the account can't be read", async () => {
    answers.account = status(401);
    const out = await mount();
    expect(out.querySelector('a[href="/login"]')?.textContent).toBe("Sign in"); expect(out.querySelector("form")).toBeNull();
    answers.account = status(503);
    const unknown = await mount();
    expect(alertText(unknown)).toContain("can't show which account"); expect(unknown.querySelector("form")).toBeNull();
    expect(unknown.querySelector('a[href="/login"]')?.textContent).toBe("sign in again");
    answers.account = person("a1", "first@example.test");
    await act(async () => button(unknown, "Try again").click());
    expect(unknown.querySelector("form")).not.toBeNull();
  });

  it("puts nothing that loads later above the sign-out button, where it would move the button away from a finger", async () => {
    const resume = pauseReads();
    const container = await mount();
    const above = () => { const range = document.createRange(); range.setStart(container, 0); range.setEndBefore(container.querySelector('[aria-labelledby="account-sign-out"]')!); return range.toString(); };
    const before = above();
    await act(async () => resume());
    expect(container.textContent).toContain("first@example.test");
    expect(above()).toBe(before);
  });

  it("doesn't read the account while a sign-out holds reads back", async () => {
    const resume = pauseReads();
    const container = await mount();
    expect(fetch).not.toHaveBeenCalled(); expect(container.textContent).toContain("Checking who is signed in");
    await act(async () => resume());
    expect(container.textContent).toContain("first@example.test");
  });

  it("offers no password form to an account without an email", async () => {
    answers.account = person("a1", null);
    const container = await mount();
    expect(container.querySelector("form")).toBeNull(); expect(container.textContent).toContain("no email address");
    // Nor while a return to the tab reads the account again.
    answers.account = () => new Promise<Response>(() => {});
    await cameBack();
    expect(container.querySelector("form")).toBeNull(); expect(container.textContent).toContain("no email address");
  });
});

describe("changing the password", () => {
  it("sends the three passwords once, clears them and says what happened to the other devices", async () => {
    let done!: (response: Response) => void;
    answers.password = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount(); type(container);
    const form = container.querySelector("form")!;
    await act(async () => { for (let press = 0; press < 2; press++) form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await submit(container);
    expect(sent).toEqual([{ url: "/api/pilot/account/password", method: "POST", body: { accountId: "a1", currentPassword: "old-password", newPassword: "a-new-password", confirmation: "a-new-password" } }]);
    await act(async () => done(Response.json({ changed: true, otherDevicesSignedOut: true })));
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Your password is changed. Your other devices are signed out, and this one stays signed in. A device that was already signed in can keep some access for up to an hour.");
    for (const name of ["currentPassword", "newPassword", "confirmation"]) expect(field(container, name).value).toBe("");
    expect(leave).not.toHaveBeenCalled();
  });

  it("warns when the password changed but the other devices may still be signed in", async () => {
    answers.password = status(200, { changed: true, otherDevicesSignedOut: false });
    const container = await mount(); type(container); await submit(container);
    expect(alertText(container)).toContain("Your password is changed, but we couldn't sign out your other devices. Use “Sign out on every device” above.");
  });

  it("catches a mismatch before sending", async () => {
    const container = await mount(); type(container, "old-password", "a-new-password", "another-password"); await submit(container);
    expect(sent).toEqual([]); expect(alertText(container)).toContain("don't match");
  });

  it("explains a new password that is short in letters but long to store", async () => {
    const container = await mount(); type(container, "old-password", "é".repeat(37)); await submit(container);
    expect(sent).toEqual([]); expect(alertText(container)).toContain("Accented letters and emoji count for more");
  });

  it("returns to the current password when it was wrong, keeping the new one", async () => {
    answers.password = status(400, { code: "CURRENT_PASSWORD_WRONG", message: "Your current password isn't right, so nothing was changed. Try again." });
    const container = await mount(); type(container); await submit(container);
    expect(alertText(container)).toContain("nothing was changed");
    expect(document.activeElement).toBe(field(container, "currentPassword")); expect(field(container, "currentPassword").value).toBe(""); expect(field(container, "newPassword").value).toBe("a-new-password");
  });

  it("says nothing was changed when the app's own gate refused the request", async () => {
    answers.password = status(403, { message: "Request not allowed." });
    const container = await mount(); type(container); await submit(container);
    expect(alertText(container)).toContain("so nothing was changed");
  });

  it("claims neither outcome when the answer is lost or unreadable", async () => {
    for (const lost of [() => Promise.reject(new TypeError("offline")), status(200, { ok: true }), () => new Response("<html>wifi</html>"), status(502, { error: "bad gateway" }), status(403, { error: "blocked" })]) {
      answers.password = lost;
      const container = await mount(); type(container); await submit(container);
      expect(alertText(container)).toContain("may or may not be the new one");
    }
  });

  it("shows the sign-in link with the reason when the sign-in had ended", async () => {
    answers.password = status(401, { code: "SIGNED_OUT", message: "Your sign-in has ended, so nothing was changed. Sign in again." });
    const container = await mount(); type(container);
    answers.account = status(401);
    await submit(container);
    expect(alertText(container)).toContain("nothing was changed"); expect(container.querySelector('a[href="/login"]')).not.toBeNull();
  });

  it("shows nobody from an earlier check once the sign-in has ended", async () => {
    const waiting: ((response: Response) => void)[] = [];
    const wait = () => new Promise<Response>((resolve) => { waiting.push(resolve); });
    answers.password = wait;
    const container = await mount(); type(container); await submit(container);
    answers.account = wait; await cameBack();
    const [refuse, earlier] = waiting;
    await act(async () => {
      refuse(Response.json({ code: "SIGNED_OUT", message: "Your sign-in has ended, so nothing was changed. Sign in again." }, { status: 401 }));
      await new Promise((settled) => setTimeout(settled));
      // The page has asked again, and React draws that only when this block ends.
      earlier(Response.json({ accountId: "a1", email: "first@example.test" }));
      await new Promise((settled) => setTimeout(settled));
    });
    expect([waiting.length, container.textContent!.includes("first@example.test")]).toEqual([3, false]);
    await act(async () => waiting[2](new Response(null, { status: 401 })));
    expect(alertText(container)).toContain("nothing was changed"); expect(container.querySelector('a[href="/login"]')).not.toBeNull();
  });

  it("holds the page only while a change is being sent", async () => {
    let done!: (response: Response) => void;
    answers.password = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount(); type(container);
    const ask = () => window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }));
    expect(ask()).toBe(true);
    await submit(container); expect(ask()).toBe(false);
    await act(async () => done(Response.json({ changed: true, otherDevicesSignedOut: true }))); expect(ask()).toBe(true);
  });
});

describe("another person on the same device", () => {
  it("keeps typing after a return to the tab, with the email hidden until it is confirmed", async () => {
    const container = await mount(); type(container);
    let done!: (response: Response) => void;
    answers.account = () => new Promise<Response>((resolve) => { done = resolve; });
    await cameBack();
    expect(container.textContent).not.toContain("first@example.test"); expect(field(container, "username").value).toBe(""); expect(field(container, "newPassword").value).toBe("a-new-password");
    await submit(container); expect(sent).toEqual([]);
    await act(async () => done(Response.json({ accountId: "a1", email: "first@example.test" })));
    expect(field(container, "newPassword").value).toBe("a-new-password"); expect(container.textContent).toContain("first@example.test");
  });

  it("starts the form over when the return finds someone else, and at once on a real session change", async () => {
    const container = await mount(); type(container);
    answers.account = person("b2", "second@example.test");
    await cameBack();
    expect(field(container, "currentPassword").value).toBe(""); expect(container.querySelector('[data-testid="account-email"]')?.textContent).toBe("second@example.test");
    type(container);
    answers.account = () => new Promise<Response>(() => {});
    await act(async () => announcePilotSessionChange());
    expect(container.querySelector("form")).toBeNull(); expect(container.textContent).not.toContain("second@example.test");
  });
});

describe("answers that arrive after the person changed", () => {
  const second = person("b2", "second@example.test");
  const held = () => { let done!: (response: Response) => void; return { answer: () => new Promise<Response>((resolve) => { done = resolve; }), reply: (code: number, body: unknown = null) => act(async () => done(status(code, body)() as Response)) }; };

  it("ignores the earlier person's account when it lands before the page has drawn the change", async () => {
    let done!: (response: Response) => void;
    answers.account = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount();
    const draft = "terroir:pilot-setup:b2:draft"; sessionStorage.setItem(draft, "typed");
    answers.account = second;
    await act(async () => {
      // The change is known at once; React stops the first read only when this block ends.
      announcePilotSessionChange(); done(Response.json({ accountId: "a1", email: "first@example.test" }));
      await new Promise((settled) => setTimeout(settled));
      expect(confirmedAccountId()).toBeNull();
    });
    expect(sessionStorage.getItem(draft)).toBe("typed"); sessionStorage.clear();
    expect(container.querySelector('[data-testid="account-email"]')?.textContent).toBe("second@example.test");
  });

  it("ignores an answer to an earlier check when it lands before the page has drawn that it asks again", async () => {
    const container = await mount();
    let answer!: (response: Response) => void;
    answers.account = () => new Promise<Response>((resolve) => { answer = resolve; });
    await cameBack();
    const earlier = answer;
    // Without act the page draws later, as it can in a browser.
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    const seen: boolean[] = [];
    const watch = new MutationObserver(() => seen.push(container.textContent!.includes("first@example.test")));
    watch.observe(container, { childList: true, subtree: true, characterData: true });
    earlier(Response.json({ accountId: "a1", email: "first@example.test" }));
    window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } }));
    await vi.waitFor(() => expect(answer).not.toBe(earlier));
    await new Promise((resolve) => setTimeout(resolve, 20));
    watch.disconnect();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    expect([seen.includes(true), container.textContent!.includes("first@example.test")]).toEqual([false, false]);
    await act(async () => answer(new Response(null, { status: 401 })));
    expect(container.querySelector('a[href="/login"]')?.textContent).toBe("Sign in");
  });

  it("empties the typed passwords at once when someone else is here or the sign-in has ended", async () => {
    for (const reply of [status(409, { code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now, so nothing was changed." }), status(401, { code: "SIGNED_OUT", message: "Your sign-in has ended, so nothing was changed. Sign in again." })]) {
      answers.password = reply; answers.account = person("a1", "first@example.test");
      const container = await mount(); type(container);
      const inputs = ["currentPassword", "newPassword", "confirmation"].map((name) => field(container, name));
      // The page is still asking who is here.
      answers.account = () => new Promise<Response>(() => {});
      await submit(container);
      expect(inputs.map((input) => input.value)).toEqual(["", "", ""]);
      await act(async () => roots.pop()!.unmount());
    }
  });

  it("covers shown passwords and holds the form while it is unsure who is here", async () => {
    const container = await mount(); type(container);
    const shown = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => shown.click()); expect(field(container, "newPassword").type).toBe("text");
    let done!: (response: Response) => void;
    answers.account = () => new Promise<Response>((resolve) => { done = resolve; });
    await cameBack();
    expect(field(container, "newPassword").type).toBe("password"); expect(field(container, "newPassword").readOnly).toBe(true); expect(shown.disabled).toBe(true);
    await act(async () => done(Response.json({ accountId: "a1", email: "first@example.test" })));
    expect(field(container, "newPassword").readOnly).toBe(false); expect(shown.disabled).toBe(false); expect(field(container, "newPassword").value).toBe("a-new-password");
  });

  it("drops an ended sign-in's reason when the next person's sign-in ends before the page has shown them", async () => {
    answers.signOut = status(401); answers.account = person("a1", "first@example.test");
    const container = await mount();
    await act(async () => button(container, "Sign out on every device").click());
    answers.account = status(401);
    await act(async () => button(container, "Yes, sign out everywhere").click());
    expect(alertText(container)).toContain("couldn't confirm that your other devices");
    await act(async () => announcePilotSessionChange());
    expect(alertText(container)).toBeNull(); expect(container.textContent).toContain("Sign in to see your account.");
  });

  it("says nothing to the next person about an earlier one's password change", async () => {
    const change = held(); answers.password = change.answer;
    const container = await mount(); type(container); await submit(container);
    answers.account = second;
    await act(async () => announcePilotSessionChange());
    await change.reply(409, { code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now, so nothing was changed." });
    expect(alertText(container)).toBeNull();
  });

  it("has every tab ask who is here after a password answer that came too late", async () => {
    const told: string[] = [];
    vi.stubGlobal("BroadcastChannel", class { postMessage(message: { type: string }) { told.push(message.type); } close() {} });
    const change = held(); answers.password = change.answer;
    const container = await mount(); type(container); await submit(container);
    answers.account = second;
    await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
    await change.reply(200, { changed: true, otherDevicesSignedOut: true });
    expect(told).toEqual(["account-recheck"]);
  });

  it("drops the \"someone else\" notice when a third person signs in", async () => {
    answers.signOut = status(409);
    const container = await mount();
    answers.account = second;
    await act(async () => button(container, "Sign out on this device").click());
    expect(alertText(container)).toContain("Someone else is signed in");
    answers.account = person("c3", "third@example.test");
    await act(async () => announcePilotSessionChange());
    expect(alertText(container)).toBeNull();
  });

  it("leaves the next person's sign-out buttons usable while an earlier request hangs", async () => {
    answers.signOut = held().answer;
    const container = await mount();
    await act(async () => button(container, "Sign out on this device").click());
    answers.account = second;
    await act(async () => announcePilotSessionChange());
    expect(button(container, "Sign out on this device").disabled).toBe(false);
    answers.signOut = status(204);
    await act(async () => button(container, "Sign out on this device").click());
    expect(sent.at(-1)?.url).toBe("/api/pilot/session?account=b2"); expect(leave).toHaveBeenCalledExactlyOnceWith("/login");
  });

  it("keeps the button busy when the account can't be read while every device is being signed out", async () => {
    const wide = held(); answers.signOut = wide.answer;
    const container = await mount();
    await act(async () => button(container, "Sign out on every device").click());
    await act(async () => button(container, "Yes, sign out everywhere").click());
    answers.account = status(503); await cameBack();
    expect(button(container, "Signing out…").getAttribute("aria-busy")).toBe("true");
    await wide.reply(503);
  });
});

describe("signing out from the account page", () => {
  it("signs out this device directly and every device only after one more yes", async () => {
    const container = await mount();
    await act(async () => button(container, "Sign out on every device").click());
    expect(sent).toEqual([]); expect(document.activeElement?.getAttribute("role")).toBe("group");
    await act(async () => button(container, "Stay signed in").click());
    expect(document.activeElement).toBe(button(container, "Sign out on every device"));
    await act(async () => button(container, "Sign out on every device").click());
    await act(async () => button(container, "Yes, sign out everywhere").click());
    expect(sent).toEqual([{ url: "/api/pilot/session?scope=everywhere&account=a1", method: "DELETE" }]); expect(leave).toHaveBeenCalledExactlyOnceWith("/login");

    const again = await mount();
    await act(async () => button(again, "Sign out on this device").click());
    expect(sent[1]).toEqual({ url: "/api/pilot/session?account=a1", method: "DELETE" });
  });

  it("offers every device only while the account is known", async () => {
    answers.account = status(503);
    const container = await mount();
    expect(button(container, "Sign out on every device")).toBeUndefined(); expect(button(container, "Sign out on this device")).toBeDefined();
    answers.account = person("a1", "first@example.test");
    await act(async () => button(container, "Try again").click());
    await act(async () => button(container, "Sign out on every device").click());
    expect(container.querySelector("#account-everywhere")?.textContent).toContain("can keep some access for up to an hour");
  });

  it("closes the question and drops the failure when a return to the tab finds someone else", async () => {
    answers.signOut = status(503);
    const container = await mount();
    await act(async () => button(container, "Sign out on every device").click());
    await act(async () => button(container, "Yes, sign out everywhere").click());
    expect(alertText(container)).toContain("couldn't confirm that every device");
    await cameBack(); expect(alertText(container)).toContain("couldn't confirm that every device");
    answers.account = person("b2", "second@example.test");
    await cameBack();
    expect(alertText(container)).toBeNull(); expect(button(container, "Yes, sign out everywhere")).toBeUndefined();
    expect(container.querySelector('[data-testid="account-email"]')?.textContent).toBe("second@example.test");
  });

  it("changes and ends nothing for someone else, says so and shows who is here", async () => {
    for (const press of ["password", "sign-out"]) {
      window.dispatchEvent(new Event("terroir:session-changed"));
      answers.account = person("a1", "first@example.test");
      answers.password = status(409, { code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now, so nothing was changed." });
      answers.signOut = status(409);
      const container = await mount(); type(container);
      answers.account = person("b2", "second@example.test");
      if (press === "password") await submit(container); else await act(async () => button(container, "Sign out on this device").click());
      expect(alertText(container)).toContain("Someone else is signed in on this device now");
      expect(container.querySelector('[data-testid="account-email"]')?.textContent).toBe("second@example.test");
      expect(field(container, "currentPassword").value).toBe(""); expect(leave).not.toHaveBeenCalled();
      // Their own next press is about them, so the old words go.
      answers.signOut = status(503);
      await act(async () => button(container, "Sign out on this device").click());
      expect(container.textContent).not.toContain("Someone else is signed in"); expect(container.textContent).toContain("still signed in");
      await act(async () => roots.pop()!.unmount());
    }
  });

  it("says the person is still signed in when it fails", async () => {
    answers.signOut = status(503);
    const container = await mount();
    await act(async () => button(container, "Sign out on this device").click());
    expect(alertText(container)).toContain("you're still signed in on this device"); expect(leave).not.toHaveBeenCalled();
  });

  it("says so after a return to the tab, even when the account could not be read", async () => {
    let done!: (response: Response) => void;
    answers.account = status(503); answers.signOut = () => new Promise<Response>((resolve) => { done = resolve; });
    const container = await mount();
    await act(async () => button(container, "Sign out on this device").click());
    answers.account = () => new Promise<Response>(() => {});
    await cameBack();
    await act(async () => done(new Response(null, { status: 503 })));
    expect(alertText(container)).toContain("you're still signed in on this device");
    // The next person starts without it.
    await act(async () => announcePilotSessionChange());
    expect(alertText(container)).toBeNull();
  });

  it("does not claim the other devices are signed out when this sign-in had ended", async () => {
    answers.signOut = status(401);
    const container = await mount();
    await act(async () => button(container, "Sign out on every device").click());
    answers.account = status(401);
    await act(async () => button(container, "Yes, sign out everywhere").click());
    expect(alertText(container)).toContain("couldn't confirm that your other devices are signed out"); expect(container.querySelector('a[href="/login"]')).not.toBeNull();
  });
});
