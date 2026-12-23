import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForgotView } from "./forgot-view";

let root: Root;
let container: HTMLElement;
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(<ForgotView offered />));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

async function send(email: string, response: () => Response | Promise<Response>) {
  const fetch = vi.fn().mockImplementation(async () => response());
  vi.stubGlobal("fetch", fetch);
  container.querySelector<HTMLInputElement>('[name="email"]')!.value = email;
  await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  return fetch;
}

describe("the forgotten-password page", () => {
  it("needs no script to stay safe: a POST form, labelled, with no server action", () => {
    const html = renderToStaticMarkup(<ForgotView offered />);
    expect(html).toContain('action="/login/forgot"');
    expect(html).toContain('method="post"');
    expect(html).toContain('for="forgot-email"');
    expect(html).toContain('href="/login"');
    expect(html).not.toContain("$ACTION_");
    expect(html).toMatch(/<button type="submit" disabled=""/);
    expect(html).toContain("needs JavaScript");
  });

  it("says the same thing for every accepted address and claims no account exists", async () => {
    const words: string[] = [];
    for (const email of ["known@example.test", "nobody@example.test"]) {
      const fetch = await send(email, () => Response.json({ accepted: true }));
      expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/pilot/session/recovery", expect.objectContaining({ method: "POST", credentials: "same-origin", redirect: "error", body: JSON.stringify({ email }) }));
      const status = container.querySelector('[role="status"]')!;
      expect(document.activeElement).toBe(status.querySelector("h1"));
      expect(status.textContent).toContain("If ");
      expect(status.textContent).not.toContain(email);
      words.push(status.textContent!.replace(`${email[0]}•••`, "ADDRESS"));
      await act(async () => root.unmount());
      root = createRoot(container);
      await act(async () => root.render(<ForgotView offered />));
    }
    expect(words[1]).toBe(words[0]);
  });

  it("lets a person correct a wrong address, with the field in focus and empty", async () => {
    await send("wrong@example.test", () => Response.json({ accepted: true }));
    await act(async () => { container.querySelector<HTMLButtonElement>('button[type="button"]')!.click(); });
    const field = container.querySelector<HTMLInputElement>('[name="email"]')!;
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
  });

  it("is empty after it is left, also when the browser brings it back from its memory", async () => {
    const leave = (type: string, persisted: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event(type), { persisted })); });
    const field = () => container.querySelector<HTMLInputElement>('[name="email"]')!;
    for (const [type, persisted] of [["pagehide", true], ["pagehide", false], ["pageshow", true]] as const) {
      await send("someone@example.test", () => Response.json({ accepted: true }));
      expect(container.textContent).toContain("Check your email");
      await leave(type, persisted);
      expect(container.textContent).not.toMatch(/Check your email|example\.test/);
      expect(field().value).toBe("");

      await send("someone@example.test", () => new Response("", { status: 502 }));
      await leave(type, persisted);
      expect(field().value).toBe("");
      expect(container.querySelector('[role="alert"]')).toBeNull();
    }
    field().value = "typing@example.test";
    await leave("pageshow", false);
    expect(field().value).toBe("typing@example.test");
  });

  it("does not show an address when the answer comes after the page was left", async () => {
    let answer: (response: Response) => void = () => {};
    await send("someone@example.test", () => new Promise<Response>((resolve) => { answer = resolve; }));
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    await act(async () => { answer(Response.json({ accepted: true })); });
    expect(container.textContent).not.toContain("Check your email");
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  it("offers no form where reset is off, and says who to ask", () => {
    const html = renderToStaticMarkup(<ForgotView offered={false} />);
    expect(html).not.toContain("<form");
    expect(html).toContain("Ask the owner");
    expect(html).toContain('href="/login"');
  });

  it.each([
    ["too many tries", () => Response.json({ code: "TOO_MANY", message: "server words" }, { status: 429 }), /Wait a minute/],
    ["an outage", () => new Response("<html>", { status: 502 }), /isn't available right now/],
    ["no connection", () => Promise.reject(new Error("offline")), /isn't available right now/],
    ["an answer it does not know", () => Response.json({ accepted: "yes" }), /isn't available right now/],
  ] as const)("keeps the form and explains %s", async (_name, response, words) => {
    await send("known@example.test", response as () => Response);
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toMatch(words);
    expect(alert.textContent).not.toContain("server words");
    expect(container.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("known@example.test");
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });
});
