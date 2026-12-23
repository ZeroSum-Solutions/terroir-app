import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionNotice, OFFLINE_WORDS, useRetryOnReconnect } from "./connection-notice";

let root: Root; let container: HTMLDivElement; let online = true;
async function connection(next: boolean) { online = next; await act(async () => { window.dispatchEvent(new Event(next ? "online" : "offline")); }); }

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  online = true; vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("offline notice", () => {
  it("appears when the connection drops and goes away when it returns", async () => {
    await act(async () => root.render(<ConnectionNotice />));
    const region = container.querySelector('[role="status"]')!;
    expect(region.textContent).toBe(""); expect(region.hasAttribute("data-offline")).toBe(false);
    await connection(false);
    expect(container.querySelector('[role="status"]')).toBe(region);
    expect(region.textContent).toBe(OFFLINE_WORDS); expect(region.getAttribute("data-offline")).toBe("true");
    await connection(true);
    expect(region.textContent).toBe(""); expect(region.hasAttribute("data-offline")).toBe(false);
  });

  it("shows at once on a screen opened without a connection", async () => {
    online = false;
    await act(async () => root.render(<ConnectionNotice />));
    expect(container.textContent).toBe(OFFLINE_WORDS);
  });

  it("claims nothing in the page the server sends", () => {
    online = false;
    expect(renderToString(<ConnectionNotice />)).not.toContain("offline.");
  });

  it("never says an entry is saved, kept for later or queued", () => {
    expect(OFFLINE_WORDS).not.toMatch(/sav|queue|later|automatic|sync/i);
  });
});

describe("retry on reconnect", () => {
  function Screen({ unavailable, retry }: { unavailable: boolean; retry: () => void }) { useRetryOnReconnect(unavailable, retry); return null; }

  it("runs the newest retry once per reconnect, and only while the screen is unavailable", async () => {
    const first = vi.fn(), second = vi.fn();
    await act(async () => root.render(<Screen unavailable={false} retry={first} />));
    await connection(false); await connection(true);
    expect(first).not.toHaveBeenCalled();
    await act(async () => root.render(<Screen unavailable retry={first} />));
    expect(first).not.toHaveBeenCalled();
    await act(async () => root.render(<Screen unavailable retry={second} />));
    await connection(false); expect(second).not.toHaveBeenCalled();
    await connection(true);
    expect(second).toHaveBeenCalledTimes(1); expect(first).not.toHaveBeenCalled();
  });
});
