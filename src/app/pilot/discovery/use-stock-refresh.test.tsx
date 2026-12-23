import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { scope } from "@/domains/pilot/advice/fixtures.test-helper";
import { emitProposalChanged } from "@/lib/pilot/assistant-events";
import { useStockRefresh } from "./use-stock-refresh";

it.each([["the same load", "first", 1], ["another load", "second", 0]])("reads again after a send when %s is on screen", async (_name, shownAfter, times) => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const read = vi.fn(() => new Promise<never>(() => {})), nothing = () => {};
  function Screen({ shown, busy }: { shown: string; busy: boolean }) { useStockRefresh({ scope, shown, busy, isBusy: () => busy, read, onFresh: nothing, onFailed: nothing, reload: nothing }); return null; }
  const root = createRoot(document.createElement("div")), show = (shown: string, busy: boolean) => act(async () => root.render(<Screen shown={shown} busy={busy} />));
  await show("first", true); await act(async () => emitProposalChanged({ businessId: scope.tenantId, venueId: scope.venueId! })); expect(read).not.toHaveBeenCalled();
  await show(shownAfter, true); await show(shownAfter, false); expect(read).toHaveBeenCalledTimes(times);
  await act(async () => root.unmount());
});
