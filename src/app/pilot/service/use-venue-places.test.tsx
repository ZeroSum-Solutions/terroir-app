import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { user, scope, id, workspace } from "@/domains/custody/venue-place.fixtures.test-helper";
import { venuePlaceRecoveryKey } from "@/domains/custody/venue-place-recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import { useVenuePlaces } from "./use-venue-places";

let root: Root, seen: boolean[];
const held: { current: ReturnType<typeof useVenuePlaces> | null } = { current: null };
function Probe({ at }: { at: CustodyScope }) {
  const places = useVenuePlaces(user, at, false, () => {}), activate = places.activate;
  useEffect(() => activate(), [activate]);
  useEffect(() => { seen.push(places.dirty); }, [places.dirty]);
  useEffect(() => { held.current = places; });
  return null;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); seen = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

describe("the lock that keeps a person on a page with unsent place changes", () => {
  it("stays on when places can't load for a venue whose saved place change was never read", async () => {
    let down = false;
    vi.stubGlobal("fetch", vi.fn(async () => down ? new Response("down", { status: 503 }) : Response.json(workspace)));
    await act(async () => root.render(<Probe at={scope} />)); await settle(); expect(seen.at(-1)).toBe(false);
    down = true; await act(async () => root.render(<Probe at={{ ...scope, venueId: id(77) }} />)); await settle();
    expect(seen.at(-1)).toBe(true);
  });
  it("lets the person leave when places load but the saved place change can't be read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
    localStorage.setItem(venuePlaceRecoveryKey(user, scope), "{corrupt");
    await act(async () => root.render(<Probe at={scope} />)); await settle();
    expect(seen.at(-1)).toBe(false);
  });
  it("comes back on after an unreadable place change when another venue's places can't load", async () => {
    let down = false;
    vi.stubGlobal("fetch", vi.fn(async () => down ? new Response("down", { status: 503 }) : Response.json(workspace)));
    localStorage.setItem(venuePlaceRecoveryKey(user, scope), "{corrupt");
    await act(async () => root.render(<Probe at={scope} />)); await settle(); expect(seen.at(-1)).toBe(false);
    down = true; await act(async () => root.render(<Probe at={{ ...scope, venueId: id(77) }} />)); await settle();
    expect(seen.at(-1)).toBe(true);
  });
  it("comes back on when the same venue's places stop loading after a session change", async () => {
    let down = false;
    vi.stubGlobal("fetch", vi.fn(async () => down ? new Response("down", { status: 503 }) : Response.json(workspace)));
    localStorage.setItem(venuePlaceRecoveryKey(user, scope), "{corrupt");
    await act(async () => root.render(<Probe at={scope} />)); await settle(); expect(seen.at(-1)).toBe(false);
    down = true; await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed")); }); await settle();
    expect(seen.at(-1)).toBe(true);
  });
  it("settles loading and keeps unsaved text when the session changes while text is unsaved", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
    await act(async () => root.render(<Probe at={scope} />)); await settle();
    await act(async () => { await new Promise(r => setTimeout(r, 0)); held.current!.activate(); });
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    await act(async () => { held.current!.change({ name: "Back cellar" }); });
    expect(held.current!.unsaved?.name).toBe("Back cellar");
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "sign-in" } })); }); await settle();
    expect(held.current!.loading).toBe(false); expect(held.current!.unsaved?.name).toBe("Back cellar"); expect(held.current!.dirty).toBe(true);
    vi.restoreAllMocks();
  });
});
