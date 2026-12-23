import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegisterOfflinePage } from "./register-offline-page";

async function visit() {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<RegisterOfflinePage />));
  await act(async () => root.unmount());
}
function browserWith(register: () => Promise<unknown>) {
  const spy = vi.fn(register);
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { register: spy } });
  return spy;
}

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); Reflect.deleteProperty(navigator, "serviceWorker"); });

describe("offline page registration", () => {
  it("registers the one worker for the whole site in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const register = browserWith(async () => ({}));
    await visit();
    expect(register.mock.calls).toEqual([["/sw.js", { scope: "/", updateViaCache: "none" }]]);
  });
  it("stays off outside production", async () => {
    const register = browserWith(async () => ({}));
    await visit();
    expect(register).not.toHaveBeenCalled();
  });
  it("leaves the app alone when the browser refuses or has no service workers", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(visit()).resolves.toBeUndefined();
    const register = browserWith(async () => { throw new TypeError("bad HTTP response code (404)"); });
    await expect(visit()).resolves.toBeUndefined();
    expect(register).toHaveBeenCalledOnce();
  });
});
