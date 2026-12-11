"use client";

import { useId, useRef, useState } from "react";
import { ActionDialog } from "@/components/action-dialog";
import { ActionIsland } from "@/components/terroir-ui/action-island";
import { PressButton } from "@/components/terroir-ui/press-button";
import { CustodyContractError } from "@/domains/custody/contract";
import {
  createServiceCommand, previewServiceCommand, selectPhysicalBottle,
  type PhysicalBottle, type ServiceCommandInput,
} from "@/domains/custody/physical-command";
import { SAMPLE_SERVICE_BOTTLES, SAMPLE_SERVICE_SCOPE, SAMPLE_WINES } from "./sample-data";

type ActionKind = "" | "open" | "pour" | "waste" | "close";
type Attempt = { kind: ActionKind; amount: string; reason: string; retained: boolean };
type Pending = { target: string; continue: () => void };
const emptyAttempt = (): Attempt => ({ kind: "", amount: "", reason: "", retained: false });
const refusalCopy: Record<string, string> = {
  invalid_contract: "Enter a whole amount above 0 ml, and a reason for waste.",
  insufficient_bottle_volume: "This selected bottle does not contain enough wine.",
  bottle_not_open: "Open this selected bottle before pouring or wasting.",
  bottle_not_sealed: "Only a sealed bottle can be opened.",
  explicit_waste_required: "Waste the remaining wine explicitly before closing.",
};

/** An in-memory clickthrough; this hook never writes a stock record. */
export function useServiceRehearsal() {
  const [bottles, setBottles] = useState<PhysicalBottle[]>(() => SAMPLE_SERVICE_BOTTLES.map(({ bottle }) => ({ ...bottle })));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [result, setResult] = useState("");
  const sequence = useRef(400);
  const actionId = useId();
  const amountId = useId();
  const reasonId = useId();
  const selected = selectedId ? selectPhysicalBottle(bottles, selectedId) : null;
  const attempt = selectedId ? attempts[selectedId] : undefined;
  const unreviewed = Boolean(attempt && !attempt.retained);

  function requestTransition(target: string, next: () => void) {
    if (unreviewed) setPending({ target, continue: next });
    else next();
  }

  function chooseBottle(id: string) {
    if (id === selectedId) return;
    requestTransition("change physical bottles", () => { setSelectedId(id); setResult(""); });
  }

  function updateAttempt(patch: Partial<Attempt>) {
    if (!selectedId) return;
    setAttempts((current) => ({ ...current, [selectedId]: { ...(current[selectedId] ?? emptyAttempt()), ...patch, retained: false } }));
    setResult("");
  }

  function updateAmount(value: string) {
    if (value.length > 10) {
      setResult("Refused: Enter no more than 10 decimal digits in ml. No stock changed.");
      return;
    }
    updateAttempt({ amount: value });
  }

  function clearAttempt() {
    if (!selectedId) return;
    setAttempts((current) => {
      const next = { ...current };
      delete next[selectedId];
      return next;
    });
    setResult("Sample attempt cleared. No stock changed.");
  }

  function retainAttempt() {
    if (!selectedId || !attempt) return;
    setAttempts((current) => ({ ...current, [selectedId]: { ...current[selectedId], retained: true } }));
    setResult("Sample attempt retained for this visit. No stock changed.");
  }

  function resolvePending(retain: boolean) {
    if (!pending) return;
    if (selectedId) {
      setAttempts((current) => {
        const next = { ...current };
        if (retain && next[selectedId]) next[selectedId] = { ...next[selectedId], retained: true };
        else delete next[selectedId];
        return next;
      });
    }
    const next = pending.continue;
    setPending(null);
    next();
  }

  function preview() {
    if (!selected || !attempt) return;
    if (!attempt.kind) { setResult("Refused: Choose a sample action."); return; }
    if ((attempt.kind === "pour" || attempt.kind === "waste") && !/^[0-9]+$/.test(attempt.amount)) {
      setResult("Refused: Enter an unsigned whole base-10 amount in ml. No stock changed.");
      return;
    }
    const operationKey = `00000000-0000-4000-8000-${String(sequence.current++).padStart(12, "0")}`;
    let input: ServiceCommandInput;
    if (attempt.kind === "open") input = { operationKey, kind: "open", preservationMethod: "none" };
    else if (attempt.kind === "close") input = { operationKey, kind: "close" };
    else if (attempt.kind === "waste") input = { operationKey, kind: "waste", amountMl: Number(attempt.amount), reason: attempt.reason };
    else input = { operationKey, kind: "pour", amountMl: Number(attempt.amount) };
    try {
      const physical = selectPhysicalBottle(bottles, selected.bottleId);
      const command = createServiceCommand(physical, SAMPLE_SERVICE_SCOPE, input);
      const next = previewServiceCommand(command, physical, SAMPLE_SERVICE_SCOPE);
      setBottles((current) => current.map((bottle) => bottle.bottleId === next.bottleId ? next : bottle));
      clearAttempt();
      setResult(`Sample ${attempt.kind} previewed for this physical bottle. No stock changed.`);
    } catch (error) {
      const code = error instanceof CustodyContractError ? error.code : "invalid_contract";
      setResult(`Refused: ${refusalCopy[code] ?? "This selected bottle cannot accept that action."} No stock changed.`);
    }
  }

  const panel = (
    <>
      <ActionIsland label="Open sample service" title="Exact-bottle sample service" dirty={unreviewed}>
        <section aria-label="Sample service rehearsal" className="space-y-md">
          <p className="text-control text-ink-soft">{SAMPLE_WINES[0].producer} · {SAMPLE_WINES[0].name} · {SAMPLE_WINES[0].vintage}. Current visit only. No stock changed.</p>
          <div role="group" aria-label="Choose a sample physical bottle" className="grid gap-sm sm:grid-cols-2">
            {SAMPLE_SERVICE_BOTTLES.map(({ bottle, label, sampleLocation }) => (
              <div key={bottle.bottleId} className="min-w-0 rounded-card border border-edge bg-surface p-sm">
                <PressButton aria-pressed={selectedId === bottle.bottleId} onClick={() => chooseBottle(bottle.bottleId)} className="w-full">{label}</PressButton>
                <p className="mt-xs break-all text-control text-ink-soft">ID: {bottle.bottleId}</p>
                <p className="text-control text-ink-soft">{sampleLocation}</p>
              </div>
            ))}
          </div>
          {selected ? (
            <div className="rounded-card border border-rule bg-surface p-md">
              <p className="text-control font-medium text-ink">Selected physical bottle: {SAMPLE_SERVICE_BOTTLES.find(({ bottle }) => bottle.bottleId === selectedId)?.label}</p>
              <div className="mt-xs grid gap-3xs text-control text-ink-soft">
                <div className="break-all">ID: {selected.bottleId}</div>
                <div className="break-all">Lot: {selected.lotId}</div>
                <div>Sample location: {SAMPLE_SERVICE_BOTTLES.find(({ bottle }) => bottle.bottleId === selectedId)?.sampleLocation}</div>
                <div>Capacity: {selected.capturedCapacityMl} ml</div>
                <div>Status: {selected.status}</div>
                <div>Remaining: {selected.remainingMl} ml</div>
                <div>Version: {selected.stateVersion}</div>
              </div>
              <label htmlFor={actionId} className="mt-md block text-control font-medium text-ink">Sample action</label>
              <select id={actionId} aria-label="Sample action" value={attempt?.kind ?? ""} onChange={(event) => updateAttempt({ kind: event.target.value as ActionKind, amount: "", reason: "" })} className="mt-xs min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-control text-ink focus-ring">
                <option value="">Choose action</option><option value="open">Open</option><option value="pour">Pour</option><option value="waste">Waste</option><option value="close">Close</option>
              </select>
              {attempt?.kind === "pour" || attempt?.kind === "waste" ? <label htmlFor={amountId} className="mt-md block text-control font-medium text-ink">Amount in ml<input id={amountId} aria-label="Amount in ml" type="text" inputMode="decimal" maxLength={10} value={attempt.amount} onChange={(event) => updateAmount(event.target.value)} className="mt-xs min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-control text-ink focus-ring" /></label> : null}
              {attempt?.kind === "waste" ? <label htmlFor={reasonId} className="mt-md block text-control font-medium text-ink">Waste reason<input id={reasonId} aria-label="Waste reason" type="text" maxLength={500} value={attempt.reason} onChange={(event) => updateAttempt({ reason: event.target.value })} className="mt-xs min-h-11 w-full rounded-md border border-edge bg-surface px-sm text-control text-ink focus-ring" /></label> : null}
              <div className="mt-md flex flex-wrap gap-sm"><PressButton tone="primary" onClick={preview}>Preview action</PressButton><PressButton disabled={!unreviewed} onClick={retainAttempt}>Retain current attempt</PressButton><PressButton disabled={!attempt} onClick={clearAttempt}>Discard current attempt</PressButton></div>
            </div>
          ) : <p className="text-control text-ink-soft">Select a physical bottle before trying an action.</p>}
          {Object.entries(attempts).filter(([, value]) => value.retained).map(([id, value]) => <p key={id} className="break-all text-control text-ink-soft">Retained sample attempt for {SAMPLE_SERVICE_BOTTLES.find(({ bottle }) => bottle.bottleId === id)?.label}: {value.kind || "unselected action"}{value.amount ? ` · ${value.amount} ml` : ""}. This visit only.</p>)}
          <p role="status" className="text-control text-risk-ink">{result}</p>
        </section>
      </ActionIsland>
      <ActionDialog open={Boolean(pending)} title="Resolve sample attempt" description={`You have an unreviewed bottle-bound attempt. Retain or discard it before you ${pending?.target ?? "continue"}. Cancel keeps editing.`} confirmLabel="Retain attempt" onConfirm={() => resolvePending(true)} onClose={() => setPending(null)} tone="neutral">
        <PressButton onClick={() => resolvePending(false)} className="w-full">Discard attempt</PressButton>
      </ActionDialog>
    </>
  );
  return { panel, requestTransition, hasAttempt: unreviewed };
}
