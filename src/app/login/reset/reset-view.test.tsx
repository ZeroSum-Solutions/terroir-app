import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as navigation from "@/lib/pilot/navigation-events";
import { ResetView, resetMetadata } from "./reset-view";

const TOKEN = "synthetic_hash_0123456789";
const PASSWORD = "synthetic-new-password";
let root: Root;
let container: HTMLElement;
let fetch: ReturnType<typeof vi.fn>;
let navigate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  navigate = vi.spyOn(window.location, "assign").mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(params: Record<string, string | string[]> = { token_hash: TOKEN }) {
  const view = await ResetView({ searchParams: Promise.resolve(params) });
  await act(async () => root.render(view));
}
async function submit(answer: Response) {
  fetch.mockResolvedValueOnce(answer);
  await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
function type(password: string, confirm: string) {
  container.querySelector<HTMLInputElement>('[name="password"]')!.value = password;
  container.querySelector<HTMLInputElement>('[name="confirm"]')!.value = confirm;
}
const heading = () => container.querySelector("h1")!.textContent;
const refusal = (code: string, status: number) => Response.json({ code, message: "server words" }, { status });

describe("the page an emailed link opens", () => {
  it("spends nothing when it opens, and tells no other site its address", async () => {
    await open();
    expect(fetch).not.toHaveBeenCalled();
    expect(container.querySelector('button[type="submit"]')!.textContent).toBe("Continue");
    expect(container.querySelector("form")!.getAttribute("method")).toBe("post");
    expect(resetMetadata.referrer).toBe("no-referrer");
  });

  it.each([[{}], [{ token_hash: "short" }], [{ token_hash: [TOKEN, TOKEN] }], [{ token_hash: "<script>alert(1)</script>" }]])("offers a new link when the address has no usable token and no reset is open: %j", async (params) => {
    fetch.mockResolvedValueOnce(Response.json({ ready: false, email: null }));
    await open(params as Record<string, string>);
    expect(heading()).toBe("You need a new link");
    expect(container.querySelector('a[href="/login/forgot"]')!.textContent).toBe("Ask for a new link");
    expect(container.querySelector("form")).toBeNull();
  });

  it("returns to the password step after a refresh while the reset is open", async () => {
    fetch.mockResolvedValueOnce(Response.json({ ready: true, email: "guest@example.test" }));
    await open({});
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/pilot/session/recovery", expect.not.objectContaining({ method: "POST" }));
    expect(heading()).toBe("Choose a new password");
    expect(container.textContent).toContain("guest@example.test");
    expect(container.querySelector('a[href="/login"]')!.textContent).toBe("Back to sign in");
  });

  it("says when it could not check, rather than that the link is gone", async () => {
    fetch.mockRejectedValueOnce(new Error("offline"));
    await open({});
    expect(heading()).toBe("We couldn't check your reset");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    expect(container.querySelector('a[href="/login/forgot"]')).not.toBeNull();
    fetch.mockResolvedValueOnce(Response.json({ ready: true, email: "guest@example.test" }));
    await act(async () => { container.querySelector<HTMLButtonElement>('button[type="button"]')!.click(); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(heading()).toBe("Choose a new password");
  });

  it("goes from Continue to the new password to sign-in", async () => {
    const replace = vi.spyOn(window.history, "replaceState");
    await open();
    await submit(Response.json({ ready: true, email: "guest@example.test" }));
    expect(fetch).toHaveBeenLastCalledWith("/api/pilot/session/recovery/verify", expect.objectContaining({ method: "POST", body: JSON.stringify({ tokenHash: TOKEN }) }));
    expect(replace).toHaveBeenCalledWith(null, "", "/login/reset");
    expect(heading()).toBe("Choose a new password");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    expect(container.textContent).toContain("guest@example.test");
    expect(container.querySelector<HTMLInputElement>('[autocomplete="username"]')!.value).toBe("guest@example.test");
    const changed = vi.spyOn(navigation, "announcePilotSessionChange");
    type(PASSWORD, PASSWORD);
    await submit(Response.json({ changed: true, signedOut: true }));
    expect(changed).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenLastCalledWith("/api/pilot/session/recovery/password", expect.objectContaining({ body: JSON.stringify({ password: PASSWORD, confirm: PASSWORD }) }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/login?reset_done=1");
  });

  it("sends nothing for two different passwords and keeps what was typed", async () => {
    await open();
    await submit(Response.json({ ready: true, email: null }));
    type(PASSWORD, "another-password");
    await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(fetch).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="alert"]')!.textContent).toMatch(/don't match/);
    expect(container.querySelector<HTMLInputElement>('[name="password"]')!.value).toBe(PASSWORD);
  });

  it("ends on an expired or used link", async () => {
    await open();
    await submit(refusal("LINK_INVALID", 410));
    expect(heading()).toBe("You need a new link");
    expect(container.textContent).toContain("expired or was already used");
    expect(container.textContent).not.toContain("server words");
    expect(container.textContent).toContain("Ask for a new link");
  });

  it("keeps the link when Auth could not be reached", async () => {
    const replace = vi.spyOn(window.history, "replaceState");
    await open();
    await submit(refusal("UNAVAILABLE", 503));
    expect(replace).not.toHaveBeenCalled();
    expect(container.querySelector('button[type="submit"]')!.textContent).toBe("Continue");
    expect(container.querySelector('[role="alert"]')!.textContent).toMatch(/isn't available right now/);
  });

  it("does not claim either way when the answer to a save is lost", async () => {
    await open();
    await submit(Response.json({ ready: true, email: null }));
    const recheck = vi.spyOn(navigation, "askOtherTabsToRecheck");
    const changed = vi.spyOn(navigation, "announcePilotSessionChange");
    type(PASSWORD, PASSWORD);
    await submit(new Response("<html>", { status: 502 }));
    // It may have gone through and signed this browser out, so other tabs ask for themselves.
    expect(recheck).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')!.textContent).toMatch(/couldn't confirm the change/);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says when other devices may still be signed in", async () => {
    await open();
    await submit(Response.json({ ready: true, email: null }));
    type(PASSWORD, PASSWORD);
    await submit(Response.json({ changed: true, signedOut: false }));
    expect(heading()).toBe("Your password is changed");
    expect(container.textContent).toContain("couldn't confirm that other devices were signed out");
    expect(navigate).not.toHaveBeenCalled();
  });
});
