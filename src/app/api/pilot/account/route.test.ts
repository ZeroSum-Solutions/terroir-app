import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetRateLimitForTests } from "@/lib/api/rate-limit";
import { alice, calls, jar, resetFakeAuth, signInAs, signedInCookie } from "@/lib/auth/fake-auth.test-helper";
import { DELETE } from "../session/route";
import * as password from "./password/route";
import * as account from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));
import AccountPage, { metadata } from "@/app/pilot/account/page";

const origin = "http://127.0.0.1:3100";
const answers: [string, number][] = [];
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.dispatchEvent(new Event("terroir:session-changed"));
  answers.length = 0; resetFakeAuth(); __resetRateLimitForTests();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(window.location, "assign").mockImplementation(() => {});
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  const auth = globalThis.fetch;
  // The page's own requests reach the routes, and the routes' requests reach the fake Auth.
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    if (!String(input).startsWith("/api/")) return auth(input, init);
    const request = new Request(`${origin}${String(input)}`, { method: init.method, body: init.body });
    // Page code can't set Origin; the browser adds it on the way out.
    Object.defineProperty(request, "headers", { value: new Headers({ ...(init.headers as Record<string, string>), Origin: origin }) });
    const route = { "GET /api/pilot/account": () => account.GET(), "POST /api/pilot/account/password": () => password.POST(request), "DELETE /api/pilot/session": () => DELETE(request) };
    const name = `${request.method} ${new URL(request.url).pathname}`;
    const response = await route[name as keyof typeof route]();
    answers.push([name, response.status]);
    return response;
  }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const open = () => root.render(AccountPage());
/** Does something, waits for at least that many answers in all, and lets the page show the last one. */
async function answered(count: number, action: () => unknown): Promise<string> {
  await act(async () => { await action(); });
  // React shows a change only when `act` ends, so the wait is a row of short ones.
  await vi.waitFor(async () => { await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); expect(answers.length).toBeGreaterThanOrEqual(count); });
  await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
  return container.textContent!;
}
const button = (label: string) => [...container.querySelectorAll("button")].find((node) => node.textContent === label)!;

describe("the account routes behind /pilot/account", () => {
  it("answer one method each", () => {
    expect(Object.keys(account)).toEqual(["GET"]); expect(Object.keys(password)).toEqual(["POST"]);
    expect(metadata.title).toBe("Your account");
  });

  it("show who is signed in, change their password and sign them out", async () => {
    await signInAs(alice);
    expect(await answered(1, open)).toContain(alice.email);
    for (const [name, value] of Object.entries({ currentPassword: alice.password, newPassword: "brand-new-Secret-2", confirmation: "brand-new-Secret-2" })) container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = value;
    expect(await answered(2, () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))))
      .toContain("Your password is changed. Your other devices are signed out");
    expect(calls.find(({ what }) => what === "PUT user")?.body).toMatchObject({ password: "brand-new-Secret-2" });
    await answered(3, () => button("Sign out on this device").click());
    expect(window.location.assign).toHaveBeenCalledWith("/login");
    expect(signedInCookie()).toBe(false);
    expect(answers.slice(0, 3)).toEqual([["GET /api/pilot/account", 200], ["POST /api/pilot/account/password", 200], ["DELETE /api/pilot/session", 204]]);
  });

  it("offer only sign-in to someone signed out", async () => {
    expect(await answered(1, open)).toContain("signed out");
    expect(answers).toEqual([["GET /api/pilot/account", 401]]); expect(container.querySelector("form")).toBeNull();
  });
});
