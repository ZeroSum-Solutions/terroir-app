import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand } from "@/domains/custody/physical-command";
import { readPhysicalJournalSnapshot } from "@/domains/custody/physical-recovery";
import type { PhysicalRequest } from "@/domains/custody/physical-request";
import { beginAttempt } from "@/domains/custody/service-attempts";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { STOCK_TURN_WAIT_MS, stockTurnName } from "@/domains/custody/stock-turn";
import type { TransportOutcome } from "./physical-client-api";
import { usePhysicalOperation } from "./use-physical-operation";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("./physical-client-api", () => ({ sendPhysicalRequest: send, loadStock: vi.fn() }));
const command = createServiceCommand(bottle, scope, { kind: "pour", operationKey: id(20), amountMl: 125 });
const request: PhysicalRequest = { version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "service", command };
const receipt = { version: 1, kind: "physical_service", ...scope, operationKey: id(20), canonicalPayload: canonicalServicePayload(command), eventId: id(21), replayed: false, postState: previewServiceCommand(command, bottle, scope) };
const workspace: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" }, bottles: [], lots: [] };
const stored = () => readPhysicalJournalSnapshot(localStorage, id(90), scope, "service");
function Harness() { const op = usePhysicalOperation(workspace, "service", () => {}); return <><button onClick={() => void op.submit(request)}>Send</button><p>{op.notice}</p><output>busy:{String(op.busy)}</output></>; }
let root: Root, container: HTMLElement;
beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); send.mockReset(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); localStorage.clear(); });
/** Sends once, and has another tab holding the turn when the answer comes. */
async function answered(outcome: TransportOutcome) {
  let answer!: (value: TransportOutcome) => void; send.mockImplementation(() => new Promise<TransportOutcome>(done => { answer = done; }));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<Harness />)); await act(async () => container.querySelector("button")!.click());
  let release!: () => void; void navigator.locks.request(stockTurnName(id(90), scope), {}, () => new Promise<void>(done => { release = done; }));
  await act(async () => answer(outcome)); await act(async () => { await vi.advanceTimersByTimeAsync(STOCK_TURN_WAIT_MS * 3); });
  return async () => { await act(async () => { release(); await vi.advanceTimersByTimeAsync(STOCK_TURN_WAIT_MS); }); };
}
it("changes nothing while another tab holds the turn, and a refusal then leaves that tab's newer try alone", async () => {
  const free = await answered({ kind: "refused" });
  expect(stored().journal).toMatchObject({ status: "uncertain", attempt: 1 }); expect(container.textContent).toContain("busy:true"); expect(container.textContent).toContain("waits its turn");
  beginAttempt(localStorage, stored(), request); await free();
  expect(stored().journal).toMatchObject({ status: "uncertain", attempt: 2 }); expect(stored().journal!.rejected).toBeUndefined(); expect(container.textContent).toContain("busy:false");
});
it("keeps a receipt that came while another tab held the turn, and stores it once that is over", async () => {
  const free = await answered({ kind: "confirmed", receipt });
  expect(stored().journal!.status).toBe("uncertain"); await free();
  expect(stored().journal).toMatchObject({ status: "confirmed", receipt: { eventId: id(21) } }); expect(container.textContent).toContain("Recorded.");
});
