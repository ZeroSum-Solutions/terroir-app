import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizePostLoginPath, PasswordForm } from "./password-form";

const roots: Root[] = [];
const email = "synthetic@restaurant.test";
const password = "private-password";
let navigate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  navigate = vi.spyOn(window.location, "assign").mockImplementation(() => {});
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(nextPath = "/pilot/count?businessId=owned&venueId=assigned", passwordReset = false) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<PasswordForm nextPath={nextPath} passwordReset={passwordReset} />));
  container.querySelector<HTMLInputElement>('[name="email"]')!.value = email;
  container.querySelector<HTMLInputElement>('[name="password"]')!.value = password;
  return container;
}
function submit(container: HTMLElement) {
  return container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

describe("password sign-in product form", () => {
  it("offers the page for a forgotten password inside the form, as a link and not a button, only where reset is on", async () => {
    expect((await mount()).querySelector('a[href="/login/forgot"]')).toBeNull();
    const container = await mount(undefined, true);
    const link = container.querySelector('form a[href="/login/forgot"]');
    expect(link?.textContent).toBe("Forgot your password?");
  });

  it("uses an explicit POST fallback and retains accessible password bounds and targets", async () => {
    const container = await mount();
    const form = container.querySelector("form")!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/login");
    expect(form.querySelector('[name^="$ACTION_"]')).toBeNull();
    const field = container.querySelector<HTMLInputElement>('[name="password"]')!;
    expect(field.minLength).toBe(6);
    expect(field.maxLength).toBe(256);
    expect(field.autocomplete).toBe("current-password");
    expect(container.querySelector('label[for="login-password"]')?.textContent).toBe("Password");
    for (const node of container.querySelectorAll("input, button")) expect(node.className).toContain("min-h-11");
  });

  it("submits exactly one fixed JSON request while pending and document-navigates only after acknowledgement", async () => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn().mockReturnValue(new Promise<Response>(done => { resolve = done; }));
    vi.stubGlobal("fetch", fetch);
    const container = await mount();
    await act(async () => { submit(container); submit(container); });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/pilot/session", {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "same-origin", cache: "no-store", redirect: "error",
      body: JSON.stringify({ email, password }),
    });
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(container.querySelector("form")!.getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector('button[type="submit"] svg')?.getAttribute("class")).toContain("motion-reduce:animate-none");
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => resolve(Response.json({ authenticated: true })));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/pilot/count?businessId=owned&venueId=assigned");
    expect(container.querySelector<HTMLInputElement>('[name="password"]')!.value).toBe("");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    ["invalid credentials", () => Response.json({ message: password }, { status: 401 })],
    ["rate limited", () => Response.json({ message: password }, { status: 429 })],
    ["unavailable", () => Response.json({ message: password }, { status: 503 })],
    ["negative acknowledgement", () => Response.json({ authenticated: false })],
    ["missing acknowledgement", () => Response.json({ message: "ok" })],
    ["wrong acknowledgement type", () => Response.json({ authenticated: "true" })],
    ["HTML response", () => new Response("<html>" + password + "</html>")],
  ] as const)("clears the password, restores retry and hides response detail for %s", async (_label, response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
    const container = await mount();
    await act(async () => { submit(container); });
    expect(navigate).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLInputElement>('[name="password"]')!.value).toBe("");
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("try again");
    expect(container.textContent).not.toContain(password);
    expect(container.textContent).not.toContain(email);
    expect(container.querySelector('[name="password"]')?.getAttribute("aria-describedby")).toBe("login-error");
  });

  it("recovers from network failure and permits a fresh corrected password attempt", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error(password)).mockResolvedValueOnce(Response.json({ authenticated: true }));
    vi.stubGlobal("fetch", fetch);
    const container = await mount("//outside.example");
    await act(async () => { submit(container); });
    expect(navigate).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain(password);
    container.querySelector<HTMLInputElement>('[name="password"]')!.value = "corrected-password";
    await act(async () => { submit(container); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ email, password: "corrected-password" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/pilot");
  });
});

describe("post-login document destination", () => {
  it.each(["", "/", "/login", "/api/pilot/session", "/favicon.ico", "/cellar", "//outside.example", "https://outside.example", "/%2Foutside.example", "/pilot%2Fcount", "/pilot/count/", "/pilot\\outside", "/pilot%5Coutside", "/pilot%", "/pilot\r\nLocation:outside"])("falls back safely for %s", (next) => {
    expect(normalizePostLoginPath(next)).toBe("/pilot");
  });
  it.each(["/pilot", "/pilot/service", "/pilot/count?businessId=owned&venueId=assigned#resume"])("retains an admitted page and scope query %s", (next) => {
    expect(normalizePostLoginPath(next)).toBe(next);
  });
});

describe("password sign-in clarity", () => {
  it("tells other open windows that the person changed, only after a successful sign-in", async () => {
    const changed = vi.fn();
    window.addEventListener("terroir:session-changed", changed);
    try {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({}, { status: 401 })).mockResolvedValueOnce(Response.json({ authenticated: true })));
      const container = await mount();
      await act(async () => { submit(container); });
      expect(changed).not.toHaveBeenCalled();
      await act(async () => { submit(container); });
      expect(changed).toHaveBeenCalledOnce();
    } finally { window.removeEventListener("terroir:session-changed", changed); }
  });

  it("hides a shown password again as soon as it is submitted", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 401 })));
    const container = await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls="login-password"]')!.click());
    await act(async () => { submit(container); });
    expect(container.querySelector<HTMLInputElement>('[name="password"]')!.type).toBe("password");
  });

  it("shows and hides the password with a labelled toggle that is not the submit button", async () => {
    const container = await mount();
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-controls="login-password"]')!;
    const field = () => container.querySelector<HTMLInputElement>('[name="password"]')!;
    expect(toggle.type).toBe("button");
    expect(toggle.getAttribute("aria-label")).toBe("Show password");
    // Shown as text, a password must not be capitalized, corrected or sent to a spelling service.
    expect(["autocapitalize", "autocorrect", "spellcheck"].map((name) => field().getAttribute(name))).toEqual(["none", "off", "false"]);
    expect(field().type).toBe("password");
    await act(async () => toggle.click());
    expect(field().type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Show password");
    await act(async () => toggle.click());
    expect(field().type).toBe("password");
  });

  it.each([
    [401, "don't match an account"],
    [400, "don't match an account"],
    [429, "Too many sign-in attempts"],
    [503, "isn't available right now"],
    [403, "address can't be used to sign in"],
  ])("names the cause the server gave for status %i", async (status, text) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status })));
    const container = await mount();
    await act(async () => { submit(container); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(text);
  });

  it("does not tell a refused address to check the connection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 403 })));
    const container = await mount();
    await act(async () => { submit(container); });
    expect(container.querySelector('[role="alert"]')?.textContent).not.toContain("connection");
  });
});
