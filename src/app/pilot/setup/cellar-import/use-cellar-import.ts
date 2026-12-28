"use client";

import { useRef, useState } from "react";
import { currencyChoices, type VenueSettingsView } from "@/domains/pilot/venue-settings/contract";
import type { CostCurrency } from "@/domains/pilot/receiving/cost";
import { cellarBatches, importCellarResultSchema, type CellarLine } from "@/domains/setup/cellar-import/contract";
import { planCellar, readCellarFile, renameProducer, type CellarFile, type CellarPlan, type PlanLine } from "@/domains/setup/cellar-import/plan";
import { SheetError } from "@/domains/setup/cellar-import/xlsx";
import { outcomeUnknown, sendSetup, useAnswerGuard, type Sent } from "../setup-api";
import { readSettings } from "../venue-settings/settings-api";

const CELLAR_IMPORT_API = "/api/pilot/setup/cellar-import";
/** A send with no answer after this long is sent again. The server knows each row, so none is saved twice. */
const SEND_LIMIT_MS = 30_000;
const RETRY_AFTER_MS = [500, 2_000];
const UNREADABLE = "Terroir can't read this file. Save the list as .xlsx or CSV and try again.";

export type Review = {
  file: CellarFile; plan: CellarPlan; lines: PlanLine[];
  /** The venue's currency, or what the person chose for a venue without one. */
  currency: CostCurrency | null; choices: readonly CostCurrency[];
  /** The first row of each producer that Terroir wasn't sure of. The list stays the same while the names in it are put right. */
  doubts: number[];
};
export type Progress = { batches: CellarLine[][]; next: number; saved: number; bottles: number };
export type Step =
  | { kind: "idle"; problem: string | null } | { kind: "reading"; name: string }
  | { kind: "review"; review: Review }
  | { kind: "saving"; review: Review; progress: Progress }
  | { kind: "stopped"; review: Review; progress: Progress; message: string }
  | { kind: "done"; wines: number; bottles: number };

function doubtsIn(lines: PlanLine[]): number[] {
  const first = new Map<string, number>();
  for (const line of lines) if (!line.sure && !first.has(line.producer)) first.set(line.producer, line.row);
  return [...first.values()];
}

/** Which rows can be saved may change with the currency, so the producers to check are looked for again too. */
const inCurrency = (review: Review, currency: CostCurrency): Review => {
  const plan = planCellar(review.file, currency);
  const named = new Map(review.lines.map((line) => [line.row, line]));
  const lines = plan.lines.map((line) => {
    const kept = named.get(line.row);
    return kept ? { ...line, producer: kept.producer, wine: kept.wine, sure: kept.sure } : line;
  });
  const producers = new Map(lines.map((line) => [line.row, line.producer]));
  const doubts = review.doubts.filter((row) => producers.has(row));
  const listed = new Set(doubts.map((row) => producers.get(row)));
  return { ...review, plan, lines, currency, doubts: [...doubts, ...doubtsIn(lines.filter((line) => !listed.has(line.producer)))] };
};

const toSave = ({ row, producer, wine, vintageKind, vintageYear, volumeMl, bottles, costMinor }: PlanLine): CellarLine =>
  ({ row, producer, wine, vintageKind, ...(vintageYear === undefined ? {} : { vintageYear }), volumeMl, bottles, costMinor });

type Place = { account: string; businessId: string; venueId: string };

export function useCellarImport({ account, businessId, venueId, onSaved }: Place & { onSaved: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "idle", problem: null });
  const answerGuard = useAnswerGuard();
  /** Counts what the person started, so the answer to an earlier file never takes the place of a later one. */
  const turn = useRef(0);
  /** Set at once, before React draws again: a double tap must not start a second save, nor a file take the place of one. */
  const sending = useRef(false);

  async function take(file: File) {
    if (sending.current || step.kind === "stopped") return;
    const mine = ++turn.current;
    const current = answerGuard();
    const late = () => !current() || turn.current !== mine;
    setStep({ kind: "reading", name: file.name });
    const settings = readSettings({ accountId: account, businessId, venueId });
    try {
      const read = await readCellarFile(file);
      const view: Sent<VenueSettingsView> = await settings;
      if (late()) return;
      if (!view.ok) { setStep({ kind: "idle", problem: view.message }); return; }
      const choices = currencyChoices(view.data.currency, view.data.recordedCurrencies ?? []);
      // A venue whose costs are all in one currency has made that choice already.
      const currency = view.data.currency ?? (choices.length === 1 ? choices[0] : null);
      const plan = planCellar(read, currency);
      setStep({ kind: "review", review: { file: read, plan, lines: plan.lines, currency, choices, doubts: doubtsIn(plan.lines) } });
    } catch (error) {
      if (!late()) setStep({ kind: "idle", problem: error instanceof SheetError ? error.message : UNREADABLE });
    }
  }

  function edit(change: (review: Review) => Review) {
    setStep((now) => (now.kind === "review" ? { kind: "review", review: change(now.review) } : now));
  }

  const rename = (from: string, to: string) => edit((review) => ({ ...review, lines: renameProducer(review.lines, from, to) }));

  /** Costs are kept in the currency's smallest unit, so another currency reads them from the sheet again. The names stay as the person left them. */
  const chooseCurrency = (currency: CostCurrency) => {
    if (step.kind !== "review") return;
    try { setStep({ kind: "review", review: inCurrency(step.review, currency) }); }
    catch (error) { setStep({ kind: "idle", problem: error instanceof SheetError ? error.message : UNREADABLE }); }
  };

  async function sendBatch(review: Review, lines: CellarLine[], late: () => boolean) {
    const body = { businessId, venueId, fileSha256: review.file.sha256, currency: review.currency ?? "USD", lines };
    for (let attempt = 0; ; attempt += 1) {
      const sent = await sendSetup(CELLAR_IMPORT_API, importCellarResultSchema, { body, signal: AbortSignal.timeout(SEND_LIMIT_MS) });
      // A sign-in answer won't change by asking again.
      if (sent.ok || !outcomeUnknown(sent) || sent.status === 401 || attempt === RETRY_AFTER_MS.length || late()) return sent;
      await new Promise((done) => setTimeout(done, RETRY_AFTER_MS[attempt]));
      if (late()) return sent;
    }
  }

  async function save() {
    if (sending.current || (step.kind !== "review" && step.kind !== "stopped")) return;
    sending.current = true;
    try { await send(step); } finally { sending.current = false; }
  }

  async function send(step: Extract<Step, { kind: "review" | "stopped" }>) {
    const { review } = step;
    const mine = ++turn.current;
    const current = answerGuard();
    const late = () => !current() || turn.current !== mine;
    let progress: Progress = step.kind === "stopped" ? step.progress : { batches: cellarBatches(review.lines.map(toSave)), next: 0, saved: 0, bottles: 0 };
    setStep({ kind: "saving", review, progress });
    while (progress.next < progress.batches.length) {
      const batch = progress.batches[progress.next];
      const sent = await sendBatch(review, batch, late);
      if (late()) return;
      if (!sent.ok) {
        setStep({ kind: "stopped", review, progress, message: sent.message });
        return;
      }
      progress = { ...progress, next: progress.next + 1, saved: progress.saved + sent.data.lines, bottles: progress.bottles + sent.data.bottles };
      setStep({ kind: "saving", review, progress });
    }
    setStep({ kind: "done", wines: progress.saved, bottles: progress.bottles });
    onSaved();
  }

  /** Back to the names after a stop. Only before the first rows are saved: later, a changed name would leave two producers. */
  const reopen = () => setStep((now) => (now.kind === "stopped" && now.progress.next === 0 ? { kind: "review", review: now.review } : now));
  const clear = () => { turn.current += 1; setStep({ kind: "idle", problem: null }); };
  return { step, take, rename, chooseCurrency, save, reopen, clear };
}
