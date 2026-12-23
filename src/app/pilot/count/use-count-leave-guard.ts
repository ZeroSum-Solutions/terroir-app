import { useEffect } from "react";

/** Holds a person on the page while numbers in this tab aren't saved on this device yet. */
export function useCountLeaveGuard(open: boolean, recorded: boolean, retained: () => boolean, held: () => void) {
  useEffect(() => {
    if (!open || recorded) return;
    const guard = (event: BeforeUnloadEvent) => { if (!retained()) event.preventDefault(); };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [open, recorded, retained]);
  useEffect(() => {
    const guard = (event: Event) => { if (open && !retained()) { event.preventDefault(); held(); } };
    window.addEventListener("terroir:workspace-navigation", guard);
    return () => window.removeEventListener("terroir:workspace-navigation", guard);
  }, [open, retained, held]);
}
