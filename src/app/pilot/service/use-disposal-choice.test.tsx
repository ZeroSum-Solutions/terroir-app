import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { LocatedBottle, StockWorkspace } from "@/domains/custody/stock-read";
import type { ServiceNotice } from "./service-storage-controls";
import { useDisposalChoice } from "./use-disposal-choice";

const row = (bottleId: string): LocatedBottle => ({ bottle: { ...bottle, bottleId, status: "sealed", remainingMl: 750, stateVersion: 1 }, custodyLocationId: id(15), locationLabel: "Bin A5",
  identity: { wineId: bottle.wineId, packageId: id(16), producerName: "P", wineName: "W", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } });
const one = row(id(6)), two = row(id(7));
const data = { actorUserId: id(90), scope, bottles: [one, two] } as unknown as StockWorkspace;
type Hook = ReturnType<typeof useDisposalChoice>;
let hook: Hook, root: Root, submit: ReturnType<typeof vi.fn<() => Promise<void>>>, notify: ReturnType<typeof vi.fn<(notice: ServiceNotice) => void>>;
const probe: { current: Hook | null } = { current: null };
const base: { selected: LocatedBottle; sentKey: string | undefined; sent: null; confirmed: boolean; adoptions: number; reloads: number; locked: boolean; finished: boolean } = { selected: one, sentKey: undefined, sent: null, confirmed: false, adoptions: 0, reloads: 0, locked: false, finished: false };

function Probe(props: typeof base) {
  const value = useDisposalChoice({ ...props, data, current: () => true, sending: () => false, submit, notify, select: () => true });
  useEffect(() => { probe.current = value; });
  return null;
}
const render = async (props: Partial<typeof base>) => { await act(async () => root.render(<Probe {...base} {...props} />)); hook = probe.current!; };
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div")); submit = vi.fn(async () => {}); notify = vi.fn();
});
afterEach(async () => { await act(async () => root.unmount()); });

describe("a bottle's sale choice", () => {
  it("is dropped without a word once another bottle is the chosen one, even if an entry is recorded meanwhile", async () => {
    await render({}); await act(async () => hook.choose(one.bottle.bottleId, "sell_bottle")); await render({}); expect(hook.choice).not.toBeNull(); notify.mockClear();
    await render({ selected: two }); await render({ selected: one }); expect(hook.choice).toBeNull();
    await act(async () => hook.choose(one.bottle.bottleId, "sell_bottle")); await render({}); await render({ selected: two });
    await render({ selected: two, sentKey: "later", confirmed: true }); await render({ selected: one, sentKey: "later", confirmed: true });
    expect(hook.choice).toBeNull(); expect(notify.mock.calls.filter(([notice]) => notice.unsent)).toEqual([]);
  });
  it("is not sent while a recorded entry is on screen", async () => {
    await render({}); await act(async () => hook.choose(one.bottle.bottleId, "sell_bottle")); await render({});
    await render({ finished: true }); await act(async () => hook.send()); expect(submit).not.toHaveBeenCalled();
    await render({ finished: false }); await act(async () => hook.send()); expect(submit).toHaveBeenCalledTimes(1);
  });
});
