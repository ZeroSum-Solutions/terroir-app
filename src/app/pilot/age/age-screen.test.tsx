import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgeStanding } from "@/lib/pilot/age-contract";
import { AgeScreen } from "./age-screen";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

const NEXT = "/pilot/wines?id=example#notes";
const answer = (confirmedBy: AgeStanding["confirmedBy"], account: AgeStanding["account"] = "none"): AgeStanding => ({ version: 1, confirmedBy, account });
const NOBODY = answer(null), BROWSER = answer("browser"), ACCOUNT = answer("account", "joined"), OUTDATED = answer("browser", "joined");
const DOWN = () => Response.json({ message: "secret" }, { status: 503 });
const roots: Root[] = [];
let now = 0;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  now = 0; replace.mockClear();
  // Each look at the clock is a second later, so no press counts as the second half of a double tap.
  vi.spyOn(performance, "now").mockImplementation(() => now += 1000);
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals();
});
/** `reads` is what each GET answers, in turn; `post` what the POST answers. */
function stub(reads: (AgeStanding | (() => Response | Promise<Response>))[], post: () => Response | Promise<Response> = () => Response.json({ version: 1 })) {
  const left = [...reads];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") return post();
    const next = left.shift() ?? NOBODY;
    return typeof next === "function" ? next() : Response.json(next);
  });
  vi.stubGlobal("fetch", fetch);
  return () => fetch.mock.calls.filter(([, init]) => init?.method === "POST");
}
async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<AgeScreen next={NEXT} />));
  return container;
}
const button = (container: HTMLElement, words: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.startsWith(words))!;
const press = (container: HTMLElement, words: string) => act(async () => { button(container, words).click(); });
const title = (container: HTMLElement) => container.querySelector("h1")?.textContent;
const status = (container: HTMLElement) => container.querySelector('[role="status"]')?.textContent;
const link = (container: HTMLElement, href: string) => container.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
const session = (detail?: object) => act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail })); });
async function whileHeld(listener: (event: Event) => void, run: () => Promise<void>) {
  window.addEventListener("terroir:workspace-navigation", listener);
  try { await run(); } finally { window.removeEventListener("terroir:workspace-navigation", listener); }
}
/** An answer that comes when the test says so. */
function later() {
  let answers!: (response: Response) => void;
  const reply = new Promise<Response>((resolve) => { answers = resolve; });
  const send = (body: object) => answers(Response.json(body));
  return { reply: () => reply, send, give: (body: object) => act(async () => send(body)) };
}

describe("age screen", () => {
  it("asks in the page as sent, with nothing of the next page in it", () => {
    const html = renderToStaticMarkup(<AgeScreen next={NEXT} />);
    expect(html).toContain("Are you 21 or older?"); expect(html).not.toContain("example");
  });
  it("sends one yes, says that it is being saved, then replaces this page with the one that asked", async () => {
    const saved = later(), posts = stub([NOBODY, BROWSER], saved.reply);
    const container = await mount();
    const yes = button(container, "Yes");
    await act(async () => { yes.click(); yes.click(); });
    expect([yes.textContent, yes.disabled, status(container)]).toEqual(["Saving your answer…", true, "Saving your answer…"]);
    await saved.give({ version: 1 });
    expect(posts()).toEqual([["/api/pilot/age", expect.objectContaining({ method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", body: JSON.stringify({ oldEnough: true, ruleVersion: "age-1" }) })]]);
    expect(replace).toHaveBeenCalledExactlyOnceWith(NEXT);
    expect(link(container, NEXT)?.textContent).toBe("Go on");
  });
  it("asks the screen before it leaves, and stays with a way on when something would be lost", async () => {
    stub([NOBODY, BROWSER]);
    const container = await mount();
    await whileHeld((event) => event.preventDefault(), () => press(container, "Yes"));
    expect(replace).not.toHaveBeenCalled();
    expect(title(container)).toBe("Thank you"); expect(link(container, NEXT)).toBeTruthy();
  });
  it.each<[string, Parameters<typeof stub>[0], Parameters<typeof stub>[1], string]>([
    ["the browser refuses the cookie", [NOBODY, NOBODY], undefined, "Allow cookies"],
    ["the gate refuses", [NOBODY], () => Response.json({ message: "secret" }, { status: 403 }), "Reload the page"],
    ["the rule changed", [NOBODY], () => Response.json({ message: "secret" }, { status: 409 }), "Reload it"],
    ["it is not ready", [NOBODY], DOWN, "wrong on our side"],
    ["the check after it fails on the server", [NOBODY, DOWN], undefined, "wrong on our side"],
    ["nothing answers", [NOBODY], () => Promise.reject(new TypeError("secret")), "Check your connection"],
  ])("keeps the question, explains and gives the keyboard its place back when %s", async (_name, reads, post, words) => {
    stub(reads, post);
    const container = await mount();
    button(container, "Yes").focus();
    // A browser takes the focus from a button that is disabled; jsdom does not.
    await act(async () => { button(container, "Yes").click(); (document.activeElement as HTMLElement).blur(); });
    const alert = container.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain(words); expect(alert).not.toContain("secret"); expect(replace).not.toHaveBeenCalled();
    expect(button(container, "Yes").disabled).toBe(false); expect(document.activeElement).toBe(button(container, "Yes"));
  });
  it("sends nothing on a no, moves focus to the new heading and can go back to the question", async () => {
    const posts = stub([NOBODY]);
    const container = await mount();
    await press(container, "No");
    expect(posts()).toHaveLength(0);
    expect(title(container)).toBe("These pages are for people 21 or older");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    expect(link(container, "/login")).toBeTruthy();
    await press(container, "Go back");
    expect(title(container)).toBe("Are you 21 or older?");
  });
  it("doesn't offer to sign in to someone who is signed in", async () => {
    stub([answer(null, "signed_in")]);
    const container = await mount();
    await press(container, "No");
    expect(link(container, "/login")).toBeNull();
  });
  it("ignores the second half of a double tap on what took the button's place", async () => {
    const posts = stub([NOBODY]);
    const container = await mount();
    const followed = vi.fn((event: Event) => event.preventDefault());
    const signIn = () => act(async () => { link(container, "/login")!.click(); });
    vi.mocked(performance.now).mockImplementation(() => now);
    await press(container, "No");
    now += 150; await whileHeld(followed, signIn);
    expect(followed).not.toHaveBeenCalled();
    now += 350; await whileHeld(followed, signIn);
    expect(followed).toHaveBeenCalledOnce();
    await press(container, "Go back");
    now += 150; await press(container, "Yes");
    expect(posts()).toHaveLength(0);
  });
  it.each([["account", ACCOUNT, "Your account says"], ["browser", BROWSER, "This browser holds"]] as const)("does not ask again when the %s has answered, and never moves on by itself", async (_who, standing, words) => {
    stub([standing]);
    const container = await mount();
    expect(container.textContent).toContain(words);
    expect(status(container)).toBe("You already answered");
    expect(container.querySelector("button")).toBeNull();
    expect(link(container, NEXT)?.textContent).toBe("Go on");
    expect(replace).not.toHaveBeenCalled();
  });
  it("sends a member whose account holds no current answer to their profile, before and after a yes", async () => {
    stub([OUTDATED]);
    const before = await mount();
    expect(title(before)).toBe("Your account needs your answer"); expect(link(before, "/pilot/people/me")).toBeTruthy();
    stub([DOWN, OUTDATED]);
    const after = await mount();
    await press(after, "Yes");
    expect(title(after)).toBe("Your account needs your answer"); expect(replace).not.toHaveBeenCalled();
  });
  it("sends a member to their profile too when the browser refuses the cookie, which would not help them", async () => {
    stub([NOBODY, answer(null, "joined")]);
    const container = await mount();
    await press(container, "Yes");
    expect(link(container, "/pilot/people/me")).toBeTruthy(); expect(container.querySelector('[role="alert"]')).toBeNull();
  });
  it.each([[true], [false]])("on a late answer, moves the keyboard to the heading only if it was on this page (%s)", async (inside) => {
    const slow = later();
    stub([slow.reply]);
    const container = await mount();
    const ask = document.createElement("input"); document.body.append(ask);
    (inside ? button(container, "Yes") : ask).focus();
    await slow.give(BROWSER);
    expect(document.activeElement).toBe(inside ? container.querySelector("h1") : ask);
  });
  it.each([["the answer is nobody's", NOBODY, undefined, "Are you 21 or older?"], ["it can't be read", DOWN, undefined, "Are you 21 or older?"],
    ["it can't be read after a return to the tab", DOWN, { reason: "visibility" }, "You already answered"]] as const)("reads again when the session changes: %s", async (_what, then, detail, shown) => {
    stub([ACCOUNT, then]);
    const container = await mount();
    await session(detail);
    expect(title(container)).toBe(shown);
  });
  it.each<[string, Parameters<typeof stub>[0], string | null, string, string]>([
    ["a no", [NOBODY], "No", "These pages are for people", "Are you 21 or older?"], ["a yes that was kept", [NOBODY, BROWSER], "Yes", "Thank you", "Are you 21 or older?"],
    ["an account's answer", [ACCOUNT], null, "You already answered", "Are you 21 or older?"],
    ["a refused cookie", [answer(null, "signed_in"), answer(null, "signed_in")], "Yes", "Are you 21", ""],
  ])("starts over for the next person after %s, before the new answer comes and also when none does", async (_what, reads, words, before, says) => {
    const slow = later();
    stub([...reads, slow.reply]);
    const container = await mount();
    if (words) await press(container, words);
    expect(title(container)).toContain(before);
    await session();
    expect([title(container), status(container), container.querySelector('[role="alert"]'), link(container, NEXT)]).toEqual(["Are you 21 or older?", says, null, null]);
    await slow.give({ message: "no answer that can be read" });
    await press(container, "No");
    expect(link(container, "/login")).toBeTruthy();
  });
  it("goes back to the question also when the last person's answer came in the same moment", async () => {
    const first = later();
    stub([first.reply, later().reply]);
    const container = await mount();
    // The answer has been taken in, and the page has not drawn it yet: `act` draws at its end.
    await act(async () => {
      first.send(ACCOUNT); await new Promise((done) => setTimeout(done, 5));
      window.dispatchEvent(new CustomEvent("terroir:session-changed"));
    });
    expect(title(container)).toBe("Are you 21 or older?");
  });
  it("drops a yes that was under way when the session changed, stops it, and shows what holds for the next person", async () => {
    const saved = later(), posts = stub([NOBODY, OUTDATED], saved.reply);
    const container = await mount();
    await press(container, "Yes");
    await session();
    expect(posts()[0][1]?.signal?.aborted).toBe(true);
    expect(title(container)).toBe("Your account needs your answer");
    await saved.give({ version: 1 });
    expect(title(container)).toBe("Your account needs your answer"); expect(link(container, "/pilot/people/me")).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });
  it("lets the next person answer while the last person's yes is still on its way", async () => {
    const first = later(), second = later(), replies = [first.reply, second.reply];
    stub([NOBODY, NOBODY, BROWSER], () => replies.shift()!());
    const container = await mount();
    await press(container, "Yes"); await session();
    expect([button(container, "Yes").disabled, status(container)]).toEqual([false, ""]);
    await press(container, "Yes"); await first.give({ version: 1 });
    expect(button(container, "Saving").disabled).toBe(true); expect(replace).not.toHaveBeenCalled();
    await second.give({ version: 1 });
    expect(replace).toHaveBeenCalledExactlyOnceWith(NEXT);
  });
  it("does not let a return to the tab change the page under a yes that is being saved", async () => {
    const saved = later();
    stub([NOBODY, BROWSER, BROWSER], saved.reply);
    const container = await mount();
    await press(container, "Yes"); await session({ reason: "visibility" });
    expect(button(container, "Saving").disabled).toBe(true);
    await saved.give({ version: 1 });
    expect(replace).toHaveBeenCalledExactlyOnceWith(NEXT);
  });
  it("stops waiting for a yes that nobody answers after 30 seconds", async () => {
    vi.useFakeTimers();
    try {
      stub([NOBODY]);
      const container = await mount(), read = fetch;
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => init?.method !== "POST" ? read(url, init)
        : new Promise((_, reject) => { init.signal!.addEventListener("abort", () => reject(init.signal!.reason)); }));
      await press(container, "Yes");
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
      expect(button(container, "Saving").disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Check your connection");
      expect(button(container, "Yes").disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("takes nobody away who left the page before their yes was kept", async () => {
    const saved = later();
    stub([NOBODY, BROWSER], saved.reply);
    const container = await mount();
    await press(container, "Yes");
    await act(async () => roots.pop()!.unmount());
    await saved.give({ version: 1 });
    expect(replace).not.toHaveBeenCalled();
  });
  it("leaves the keyboard in the dialog that opens to say what leaving would lose", async () => {
    stub([NOBODY, BROWSER]);
    const container = await mount();
    const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); dialog.tabIndex = -1;
    await whileHeld((event) => { event.preventDefault(); document.body.append(dialog); dialog.focus(); }, () => press(container, "Yes"));
    expect(title(container)).toBe("Thank you"); expect(document.activeElement).toBe(dialog);
  });
  it("doesn't let a return to the tab hide a sign-out that was still being read", async () => {
    stub([ACCOUNT, later().reply, DOWN]);
    const container = await mount();
    await session();
    await session({ reason: "visibility" });
    expect(title(container)).toBe("Are you 21 or older?");
  });
  it("keeps every target at 44 px", async () => {
    stub([NOBODY]);
    const container = await mount();
    expect(container.querySelectorAll("button")).toHaveLength(2);
    for (const node of container.querySelectorAll("button")) expect(node.className).toMatch(/min-h-1[12]\b/u);
  });
});
