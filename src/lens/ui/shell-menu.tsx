"use client";

import { useEffect, useState } from "react";
import { useRouter } from "@/lens/navigation";
import { EllipsisVertical, RotateCcw } from "lucide-react";
import { PressButton } from "@/lens/ui/press-button";
import { useDemoStore } from "@/lens/core/use-demo-store";

/**
 * Header menu: Reset demo. The demo has one look, so there is no theme choice.
 * Reset also returns to Today. The mode comes from the route, so this puts a rehearsal back in venue mode too.
 */
export function ShellMenu() {
  const { reset } = useDemoStore();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(()=>{
    if(!open)return;
    function close(event:KeyboardEvent){if(event.key==="Escape")setOpen(false);}
    window.addEventListener("keydown",close);
    return ()=>window.removeEventListener("keydown",close);
  },[open]);
  return (
    <div className="relative shrink-0">
      <PressButton aria-label="Menu" aria-expanded={open} aria-controls="shell-menu" onClick={() => setOpen(!open)} className="flex items-center justify-center border-transparent bg-transparent px-0 shadow-none">
        <EllipsisVertical size={20} strokeWidth={1.75} aria-hidden="true" />
      </PressButton>
      {open ? <>
        <button type="button" aria-hidden="true" tabIndex={-1} className="fixed inset-0 z-(--z-overlay) cursor-default" onClick={() => setOpen(false)} />
        <div id="shell-menu" role="group" aria-label="Menu" className="card-surface absolute end-0 top-12 z-(--z-dialog) grid w-60 gap-sm rounded-card p-sm">
          <a href="/pilot" className="min-h-11 p-xs">Exit practice</a><PressButton data-testid="reset-demo" onClick={() => { reset(); setOpen(false); router.push("/"); }} className="flex items-center justify-center gap-xs">
            <RotateCcw size={16} aria-hidden="true" />Reset demo
          </PressButton>
        </div>
      </> : null}
    </div>
  );
}
