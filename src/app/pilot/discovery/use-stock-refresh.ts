import { useEffect, useEffectEvent, useRef } from "react";
import type { AdviceScope, AdviceWorkspace } from "@/domains/pilot/advice/contract";
import { onProposalChanged } from "@/lib/pilot/assistant-events";

type Options = {
  /** The place whose stock is on screen or was last. */ scope: AdviceScope | undefined;
  /** Which load is on screen, or null while none is. */ shown: string | null;
  busy: boolean; isBusy: () => boolean;
  read: (signal: AbortSignal) => Promise<AdviceWorkspace>;
  onFresh: (fresh: AdviceWorkspace) => void; onFailed: (error: unknown) => void;
  /** Loads the whole screen, for when no stock is shown yet. */ reload: () => void;
};

/**
 * Reads stock again, behind what is on screen, when Ask Terroir or Today says a proposal here changed. It may only have
 * been prepared or dismissed, so the person's search and open form stay as they are. A send already on its way
 * finishes first, and a read that was overtaken by one starts again.
 */
export function useStockRefresh(options: Options) {
  const reading = useRef<AbortController | null>(null), waiting = useRef(false);
  const start = useEffectEvent(() => {
    const { shown, isBusy, read, onFresh, onFailed, reload } = options;
    if (shown === null) { reload(); return; }
    if (isBusy()) { waiting.current = true; return; }
    reading.current?.abort();
    const controller = new AbortController(); reading.current = controller;
    const settle = (then: () => void) => { if (controller.signal.aborted) return; reading.current = null; if (isBusy()) waiting.current = true; else then(); };
    read(controller.signal).then(fresh => settle(() => onFresh(fresh)), error => settle(() => onFailed(error)));
  });
  const changed = useEffectEvent((businessId: string, venueId: string) => {
    const { scope } = options;
    if (!scope || scope.tenantId === businessId && scope.venueId === venueId) start();
  });
  useEffect(() => onProposalChanged(({ businessId, venueId }) => changed(businessId, venueId)), []);
  // A full load that is already under way reads the change too.
  const resume = useEffectEvent(() => { if (options.shown !== null) start(); });
  const { busy, shown } = options;
  useEffect(() => {
    if (busy) { if (reading.current) { reading.current.abort(); reading.current = null; waiting.current = true; } }
    else if (waiting.current) { waiting.current = false; resume(); }
  }, [busy]);
  // A full load is newer than any read behind it, and than a change that was waiting for one.
  useEffect(() => () => { reading.current?.abort(); reading.current = null; waiting.current = false; }, [shown]);
}
