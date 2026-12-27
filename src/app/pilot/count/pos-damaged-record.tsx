"use client";
import { AskFirst } from "../service/ask-first";

/** Shown only when this device holds a sales record it can't read and storage itself works. Nothing is removed before a copy is kept. */
export function PosDamagedRecord({ onSetAside }: { onSetAside: () => void }) {
  return <div className="mt-xs space-y-xs text-control">
    <p>The sales record saved on this device is damaged. Trying again will not fix it.</p>
    <AskFirst ask="Keep a copy and start a new sales record" yes="Yes, keep a copy and start a new sales record" no="Cancel" onYes={onSetAside}>
      <p>This keeps a copy of the damaged record on this device and starts a new, empty sales record. Nothing that was sent is changed.</p>
    </AskFirst>
  </div>;
}
