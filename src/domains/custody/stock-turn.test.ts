import { afterEach, describe, expect, it, vi } from "vitest";
import { inStockTurn, takeStockTurn } from "./stock-turn";
import { installTestLocks } from "./stock-turn.test-helper";
import { id, scope, user } from "./venue-place.fixtures.test-helper";

let locks: ReturnType<typeof installTestLocks> | null = null;
afterEach(() => { locks?.remove(); locks = null; });

describe("one turn per person and venue", () => {
  it("lets the next tab in only after the first gives its turn up", async () => {
    locks = installTestLocks();
    const first = await takeStockTurn(user, scope), order: string[] = [];
    const second = takeStockTurn(user, scope).then((turn) => { order.push("second"); return turn; });
    await new Promise((resolve) => setTimeout(resolve, 5)); order.push("first done"); first.release();
    const turn = await second;
    expect([first.state, turn.state]).toEqual(["held", "held"]); expect(order).toEqual(["first done", "second"]);
    turn.release();
  });
  it("doesn’t hold up another person or another venue", async () => {
    locks = installTestLocks();
    const turns = await Promise.all([takeStockTurn(user, scope), takeStockTurn(id(99), scope), takeStockTurn(user, { ...scope, venueId: id(98) })]);
    expect(turns.map((turn) => turn.state)).toEqual(["held", "held", "held"]); expect(locks.held()).toHaveLength(3);
  });
  it("stops waiting for a tab that keeps its turn, and says when there is no lock at all", async () => {
    locks = installTestLocks();
    const first = await takeStockTurn(user, scope);
    expect((await takeStockTurn(user, scope, 5)).state).toBe("busy");
    first.release(); expect((await takeStockTurn(user, scope)).state).toBe("held");
    locks.remove(); locks = null;
    expect((await takeStockTurn(user, scope)).state).toBe("unsupported");
  });
  it.each([["refuses", () => Promise.reject(new DOMException("no", "SecurityError"))], ["throws", () => { throw new DOMException("no", "NotSupportedError"); }]])("is not another tab’s doing when the browser %s the lock", async (_name, request) => {
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
    try { expect((await takeStockTurn(user, scope)).state).toBe("unsupported"); } finally { Reflect.deleteProperty(navigator, "locks"); }
  });
  it("saves an answer only while holding the turn, and tries more than once", async () => {
    locks = installTestLocks(); const first = await takeStockTurn(user, scope), task = vi.fn(() => "saved"); locks.giveUpAfter(5);
    expect(await inStockTurn(user, scope, task)).toEqual({ held: false }); expect(task).not.toHaveBeenCalled();
    locks.giveUpAfter(20); const later = inStockTurn(user, scope, task); setTimeout(() => first.release(), 30);
    expect(await later).toEqual({ held: true, value: "saved" }); expect(locks.held()).toEqual([]);
    locks.remove(); locks = null; expect(await inStockTurn(user, scope, task)).toEqual({ held: true, value: "saved" });
  });
});
