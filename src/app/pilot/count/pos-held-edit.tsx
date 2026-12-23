"use client";
import { PressButton } from "@/components/terroir-ui/press-button";

export type HeldChange = { label: string; here: string; saved: string };

/** One change that is on screen but that this device hasn't kept. Nothing new can be sent until a person settles it. */
export function PosHeldEdit({ changes, blocked, disabled, onKeep, onDiscard }: {
  changes: readonly HeldChange[]; /** Why it can't be kept now, when that is known. */ blocked?: string; disabled: boolean; onKeep: () => void; onDiscard: () => void;
}) {
  return <div role="alert" className="space-y-xs rounded-card border border-rule p-sm text-control">
    <p>Your last change isn’t saved. This device may be full, or another tab changed the review. Nothing new can be sent until you keep the change or use what is saved.</p>
    {changes.length > 0 && <ul className="list-disc space-y-xs pl-md">{changes.map(({ label, here, saved }) => <li key={label} className="break-words">{label}: {here || "empty"} here, {saved || "empty"} saved</li>)}</ul>}
    <p>{blocked ?? "If keeping it doesn’t work, refresh to see what is saved now. Your change stays here."}</p>
    <div className="flex flex-wrap gap-sm">
      <PressButton disabled={disabled || !!blocked} onClick={onKeep}>Keep my change</PressButton>
      <PressButton tone="secondary" disabled={disabled} onClick={onDiscard}>Use what is saved</PressButton>
    </div>
  </div>;
}

/** Shown while a refresh has failed, so an unconfirmed send never seems to be gone. */
export function PosKeptSend({ show }: { show: boolean }) {
  return show ? <p className="text-control">A send that isn’t confirmed yet is still kept on this device. Reload to check it before you leave, and don’t enter it again.</p> : null;
}
