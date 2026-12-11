import { afterEach, describe, expect, it, vi } from "vitest";
import { announcePilotSessionChange, installPilotSessionBridge, isPilotVisibilityCheck } from "./navigation-events";
afterEach(() => vi.unstubAllGlobals());
describe("shared pilot session bridge reason", () => {
 it("marks only an actual visible transition soft and leaves plain/unknown events hard", () => {
  const events: Event[] = []; const capture = (event: Event) => events.push(event);
  const dispose = installPilotSessionBridge(); window.addEventListener("terroir:session-changed", capture);
  try {
   Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); expect(events).toHaveLength(0);
   Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" }); document.dispatchEvent(new Event("visibilitychange"));
   expect(events).toHaveLength(1); expect(isPilotVisibilityCheck(events[0])).toBe(true);
   announcePilotSessionChange(); expect(isPilotVisibilityCheck(events[1])).toBe(false);
   for (const event of [new Event("terroir:session-changed"), new CustomEvent("terroir:session-changed"), new CustomEvent("terroir:session-changed", { detail: { reason: "unknown" } })]) expect(isPilotVisibilityCheck(event)).toBe(false);
  } finally { window.removeEventListener("terroir:session-changed", capture); dispose(); }
 });
 it("keeps accepted cross-tab messages hard and ignores its own sender", () => {
  const channels: Channel[] = [];
  class Channel { onmessage: ((event: MessageEvent) => void) | null = null; close = vi.fn(); postMessage = vi.fn<(message: { type: string; sender: string }) => void>(); constructor() { channels.push(this); } }
  vi.stubGlobal("BroadcastChannel", Channel); vi.stubGlobal("crypto", { randomUUID: () => "local-sender" });
  const events: Event[] = [], capture = (event: Event) => events.push(event), dispose = installPilotSessionBridge();
  window.addEventListener("terroir:session-changed", capture);
  try { announcePilotSessionChange(); const ownSender = channels[1].postMessage.mock.calls[0][0].sender; channels[0].onmessage?.(new MessageEvent("message", { data: { type: "session-changed", sender: ownSender } })); expect(events).toHaveLength(1); channels[0].onmessage?.(new MessageEvent("message", { data: { type: "session-changed", sender: "foreign" } })); expect(events).toHaveLength(2); expect(isPilotVisibilityCheck(events[1])).toBe(false); }
  finally { window.removeEventListener("terroir:session-changed", capture); dispose(); }
 });
});
