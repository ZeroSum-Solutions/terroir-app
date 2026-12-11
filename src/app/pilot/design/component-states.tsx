"use client";

import { useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { RecoveryPanel, type RecoveryState } from "@/components/terroir-ui/recovery-panel";

export function ComponentStates() {
  const [message, setMessage] = useState("");
  return (
    <details className="mt-2xl border-t border-rule pt-lg">
      <summary className="min-h-11 cursor-pointer rounded-md py-xs text-control font-medium text-ink focus-ring">Component library · inspect states</summary>
      <div className="mt-lg space-y-lg">
        <div><h2 className="font-serif text-subheading text-ink">Controls</h2><p className="mt-xs text-control text-ink-soft">Forced visual examples. Real keyboard focus remains visible on every control.</p></div>
        <div className="grid gap-sm sm:grid-cols-4">
          {(["default", "hover", "pressed", "focus", "selected", "disabled", "loading", "error"] as const).map((state) => (
            <div key={state}><p className="mb-xs text-control capitalize text-grey">{state}</p><PressButton className="w-full" data-preview-state={state} disabled={state === "disabled"} busy={state === "loading"} aria-pressed={state === "selected" || undefined} aria-invalid={state === "error" || undefined} onClick={() => setMessage(`${state} sample control activated`)}>{state === "loading" ? "Working…" : state === "error" ? "Review required" : "Sample action"}</PressButton></div>
          ))}
        </div>
        <p role="status" className="text-control text-ink-soft">{message || "Control actions update this preview message only."}</p>
        <div><h2 className="font-serif text-subheading text-ink">Recovery</h2><p className="mt-xs text-control text-ink-soft">Draft, uncertain outcome, verified receipt and conflict states remain distinct.</p></div>
        <div className="grid gap-md sm:grid-cols-2">{(["draft", "uncertain", "saved", "error"] as RecoveryState[]).map((state) => <RecoveryPanel key={state} state={state} count={6} onResume={() => setMessage(`${state} sample recovery selected; no inventory changed`)} />)}</div>
      </div>
    </details>
  );
}
