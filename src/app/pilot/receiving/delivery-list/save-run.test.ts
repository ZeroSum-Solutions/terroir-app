import { describe, expect, it, vi } from "vitest";
import { confirmDeliveryRow, prepareDeliveryRow, type DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { deliveryCandidate, deliveryId as id, deliveryRow, deliveryScope, deliverySubmission } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import type { PendingReceipt } from "../pending-receipt";
import type { ReceiptSubmission, ReceiptView, SubmitOutcome } from "../receiving-api";
import { saveRows, type SavePorts } from "./save-run";

const full = { planned: "6", arrived: "6", accepted: "6", excluded: "0", disposition: "none" as const, note: "" };
const none = { planned: "6", arrived: "6", accepted: "0", excluded: "6", disposition: "excluded" as const, note: "Corked" };
const row = (n: number, patch: Partial<DeliveryRow> = {}) => confirmDeliveryRow(deliveryRow({ id: id(100 + n), sourceRow: n, operationKey: id(200 + n), ...full, ...patch }));
const waiting = (n: number) => prepareDeliveryRow(row(n), deliverySubmission(row(n)));
const receipt = (submission: ReceiptSubmission) => ({ receipt: { operationKey: submission.operationKey } }) as unknown as ReceiptView;

/** A ledger that adds stock once per key, and ports that log every step. */
function setup(overrides: Partial<SavePorts> = {}) {
  const stock = new Map<string, ReceiptSubmission>(), sent: ReceiptSubmission[] = [], steps: string[] = [];
  const ports: SavePorts = {
    live: () => true,
    open: (item) => { steps.push(`open ${item.sourceRow}`); return true; },
    none: (item) => { steps.push(`none ${item.sourceRow}`); return true; },
    prepare: () => { steps.push("prepare"); return true; },
    keep: (candidate, submission) => { steps.push("keep"); return { version: 1, scope: deliveryScope, candidate, submission } as PendingReceipt; },
    send: async (submission): Promise<SubmitOutcome> => { steps.push("send"); sent.push(submission); stock.set(submission.operationKey, submission); return { kind: "recorded", receipt: receipt(submission) }; },
    release: (item) => { steps.push(`release ${item.sourceRow}`); return true; },
    acknowledge: () => { steps.push("acknowledge"); return true; },
    complete: () => { steps.push("complete"); return true; },
    access: () => { steps.push("access"); },
    ...overrides,
  };
  return { ports, stock, sent, steps };
}
const run = (rows: DeliveryRow[], ports: SavePorts) => saveRows(rows, deliveryScope.actorUserId, ports);

describe("saving a delivery row by row", () => {
  it("saves three rows with three keys, each kept in the browser before it is sent", async () => {
    const { ports, sent, steps } = setup();
    expect(await run([row(2), row(3), row(4)], ports)).toEqual({ saved: 3, none: 0, refused: [], stopped: null });
    expect(sent.map((item) => item.operationKey)).toEqual([id(202), id(203), id(204)]);
    expect(sent[0]).toEqual({ operationKey: id(202), approvalId: deliveryCandidate.approvalId, packageId: deliveryCandidate.packageId, packageCount: 6, packageVolumeMl: 750, sourceRef: "Invoice", expectedActorUserId: deliveryScope.actorUserId });
    expect(steps.slice(0, 6)).toEqual(["open 2", "prepare", "keep", "send", "acknowledge", "complete"]);
  });
  it("asks about each wine right before its first send, and leaves out one the catalog lists twice", async () => {
    const asked: string[] = [], { ports, sent, steps } = setup({ twice: async (candidate) => { asked.push(candidate.wineName); return candidate.wineName === "Copied"; } });
    const copied = row(4, { candidate: { ...deliveryCandidate, wineName: "Copied" } });
    expect(await run([waiting(2), row(3), copied, row(5), row(6, none)], ports)).toMatchObject({ saved: 3, none: 1, refused: [{ sourceRow: 4, message: expect.stringContaining("more than once") }], stopped: null });
    expect(asked).toEqual([deliveryCandidate.wineName, "Copied", deliveryCandidate.wineName]); expect(sent.map((item) => item.operationKey)).toEqual([id(202), id(203), id(205)]); expect(steps).not.toContain("open 4");
  });
  it("sends nothing more when the person left while a wine was asked about", async () => {
    let here = true; const { ports, sent } = setup({ live: () => here, twice: async () => { here = false; return false; } });
    expect(await run([row(2)], ports)).toBeNull(); expect(sent).toEqual([]);
  });
  it("sends nothing for a row with none accepted", async () => {
    const { ports, sent, steps } = setup();
    expect(await run([row(2, none), row(3, none)], ports)).toEqual({ saved: 0, none: 2, refused: [], stopped: null });
    expect(sent).toEqual([]); expect(steps).toEqual(["none 2", "none 3"]);
  });
  it("stops at a lost answer, then sends that same request first and adds the stock once", async () => {
    const world = setup(), answer = world.ports.send;
    // The ledger recorded row 3, but its answer never came back.
    const lossy = vi.fn(async (submission: ReceiptSubmission): Promise<SubmitOutcome> => {
      const outcome = await answer(submission); return submission.operationKey === id(203) && lossy.mock.calls.length === 2 ? { kind: "error", message: "No answer." } : outcome;
    });
    const ports = { ...world.ports, send: lossy };
    expect(await run([row(2), row(3), row(4)], ports)).toEqual({ saved: 1, none: 0, refused: [], stopped: { sourceRow: 3, message: "No answer. This receipt may already be in stock, and sending it again won’t add it twice.", unkept: false, stuck: false } });
    expect(world.sent.map((item) => item.operationKey)).toEqual([id(202), id(203)]);
    // Row 4 comes first in the list handed over; the waiting row still goes first.
    expect(await run([row(4), waiting(3)], ports)).toEqual({ saved: 2, none: 0, refused: [], stopped: null });
    expect(world.sent.map((item) => item.operationKey)).toEqual([id(202), id(203), id(203), id(204)]);
    expect(world.sent[2]).toEqual(world.sent[1]);
    expect([...world.stock.keys()]).toEqual([id(202), id(203), id(204)]);
  });
  it("sends a waiting row as it was kept, even if the row shows something else", async () => {
    const { ports, sent } = setup(), kept = waiting(3);
    await run([{ ...kept, accepted: "9", sourceRef: "Changed" }], ports);
    expect(sent).toEqual([kept.submission]);
  });
  it("stops when the key was used with other details, keeps the row, and leaves the rest unsent", async () => {
    const { ports, sent, steps } = setup({ send: async () => ({ kind: "conflict", message: "Already used." }) });
    expect(await run([row(2), row(3)], ports)).toMatchObject({ saved: 0, stopped: { sourceRow: 2, message: "Already used. An earlier try may already be in stock.", stuck: true } });
    expect(sent).toEqual([]); expect(steps).not.toContain("release 2");
  });
  const refusing = (n: number, refused: "invalid" | "not_approved") => { const world = setup(), answer = world.ports.send;
    world.ports.send = async (submission) => submission.operationKey === id(200 + n) ? { kind: "error", message: "Check the product.", refused } : answer(submission); return world; };
  it.each(["invalid", "not_approved"] as const)("opens a first request refused as %s again, and saves the others", async (refused) => {
    const { ports, sent, steps } = refusing(3, refused);
    expect(await run([row(2), row(3), row(4)], ports)).toMatchObject({ saved: 2, refused: [{ sourceRow: 3, message: refused === "invalid" ? "Check the product." : expect.stringContaining("no longer approved") }], stopped: null });
    expect(sent.map((item) => item.operationKey)).toEqual([id(202), id(204)]); expect(steps.filter((step) => step.startsWith("release"))).toEqual(["release 3"]);
  });
  it("opens a waiting row again when its approval is gone, but not when its details are refused", async () => {
    const gone = refusing(3, "not_approved");
    expect(await run([waiting(3), row(4)], gone.ports)).toMatchObject({ saved: 1, refused: [{ sourceRow: 3 }], stopped: null }); expect(gone.steps).toContain("release 3");
    // An earlier try may have been saved, and these details are refused before the ledger is asked.
    const invalid = refusing(3, "invalid");
    expect(await run([waiting(3), row(4)], invalid.ports)).toMatchObject({ saved: 0, refused: [], stopped: { sourceRow: 3, stuck: true, message: expect.stringContaining("may already be in stock") } });
    expect(invalid.steps).not.toContain("release 3"); expect(invalid.sent).toEqual([]);
  });
  it("asks once after the waiting row is settled, and sends the others only on a yes", async () => {
    for (const yes of [true, false]) {
      const goOn = vi.fn(async () => yes), { ports, sent } = setup({ goOn });
      expect(await run([row(4), waiting(3), row(5)], ports)).toEqual({ saved: yes ? 3 : 1, none: 0, refused: [], stopped: null });
      expect(sent.map((item) => item.operationKey)).toEqual(yes ? [id(203), id(204), id(205)] : [id(203)]); expect(goOn).toHaveBeenCalledTimes(1);
    }
    const goOn = vi.fn(async () => false), fresh = setup({ goOn }); await run([row(2)], fresh.ports); expect(goOn).not.toHaveBeenCalled(); expect(fresh.sent).toHaveLength(1);
  });
  it("takes the wine away only from a row whose approval is gone", async () => {
    for (const [refused, rechoose] of [["not_approved", true], ["invalid", false]] as const) {
      const { ports } = refusing(3, refused), release = vi.fn(() => true); await run([row(3)], { ...ports, release }); expect(release).toHaveBeenCalledWith(expect.objectContaining({ sourceRow: 3 }), rechoose);
    }
  });
  it("opens a receipt that had no row of its own again, once the ledger proves that it isn't in stock", async () => {
    const { ports, steps } = refusing(3, "not_approved");
    expect(await run([{ ...waiting(3), status: "legacy_pending" }], ports)).toMatchObject({ refused: [{ sourceRow: 3 }], stopped: null }); expect(steps).toContain("release 3");
  });
  it("never sends a row that is frozen for a cost, and offers no way around it", async () => {
    const { ports, sent, steps } = setup();
    expect(await run([row(2), { ...waiting(3), costRecordId: id(50) }], ports)).toMatchObject({ saved: 0, stopped: { sourceRow: 3, stuck: false, unkept: false, message: expect.stringContaining("with its cost in another window") } });
    expect(sent).toEqual([]); expect(steps).toEqual([]);
  });
  it("stops when a refused row can't be opened again", async () => {
    const { ports, sent } = refusing(2, "invalid"); ports.release = () => false;
    expect(await run([row(2), row(3)], ports)).toMatchObject({ refused: [], stopped: { sourceRow: 2, unkept: true, message: expect.stringContaining("Nothing was added to stock") } }); expect(sent).toEqual([]);
  });
  it("opens the row again when its copy can't be kept, because nothing was sent", async () => {
    const { ports, steps } = setup({ keep: () => null });
    await run([row(2)], ports); expect(steps).toEqual(["open 2", "prepare", "release 2"]);
    const waited = setup({ keep: () => null }); await run([waiting(3)], waited.ports); expect(waited.steps).toEqual(["prepare"]);
  });
  it.each([["open", { open: () => false }], ["keep", { keep: () => null }]])("sends nothing when the browser fails to %s the receipt", async (_step, broken) => {
    const { ports, sent } = setup(broken);
    expect(await run([row(2), row(3)], ports)).toMatchObject({ saved: 0, stopped: { sourceRow: 2, unkept: true } });
    expect(sent).toEqual([]);
  });
  it("sends nothing for a row that changed since it was checked", async () => {
    const { ports, sent } = setup({ prepare: () => false });
    expect(await run([row(2)], ports)).toMatchObject({ stopped: { unkept: false } }); expect(sent).toEqual([]);
  });
  it("stops when a saved row can't be marked or its copy can't be cleared", async () => {
    const marked = setup({ acknowledge: () => false });
    expect(await run([row(2), row(3)], marked.ports)).toMatchObject({ saved: 0, stopped: { unkept: true } }); expect(marked.sent).toHaveLength(1);
    const cleared = setup({ complete: () => false });
    expect(await run([row(2), row(3)], cleared.ports)).toMatchObject({ saved: 1, stopped: { sourceRow: 2, unkept: true } }); expect(cleared.sent).toHaveLength(1);
  });
  it("ends without another step when access or the session changes", async () => {
    const lost = setup({ send: async () => ({ kind: "context", state: { kind: "denied" } }) });
    expect(await run([row(2), row(3)], lost.ports)).toBeNull(); expect(lost.steps).toEqual(["open 2", "prepare", "keep", "access"]);
    let live = true; const left = setup({ live: () => live });
    const send = left.ports.send; left.ports.send = async (submission) => { live = false; return send(submission); };
    expect(await run([row(2), row(3)], left.ports)).toBeNull(); expect(left.steps).not.toContain("acknowledge"); expect(left.sent).toHaveLength(1);
  });
});
