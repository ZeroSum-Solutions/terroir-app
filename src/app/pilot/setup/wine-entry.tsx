"use client";

import { useRef, useState } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { addWinesResultSchema, SETUP_WINE_BATCH_LIMIT, wineLineSchema, type AddWinesResult, type WineLine } from "@/domains/setup/onboarding-contract";
import { describeVintage, describeVolume, keptRows, parseWineList, wineIdentity, type WineProblem } from "@/domains/setup/wine-csv";
import { INPUT, readDraft, requestKeyFor, saveDraft, sendSetup, settleRequestKey, useAnswerGuard, useHeldReason, useLeaveGuard, useOnClear, useUnfinished } from "./setup-api";
import { WineLineForm } from "./wine-line-form";

type Reviewed = { line: WineLine; assumedSize: boolean };
type Draft = { paste: string; review: Reviewed[] };

function storedDraft(account: string, slot: string): Draft {
  try {
    const parsed = JSON.parse(readDraft(account, slot) ?? "null") as Partial<Draft> | null;
    const review = Array.isArray(parsed?.review) ? parsed.review.flatMap((item: Reviewed) => {
      const line = wineLineSchema.safeParse(item?.line);
      return line.success ? [{ line: line.data, assumedSize: item.assumedSize === true }] : [];
    }) : [];
    return { paste: typeof parsed?.paste === "string" ? parsed.paste : "", review };
  } catch { return { paste: "", review: [] }; }
}

function resultLine(result: AddWinesResult): string {
  const parts = [
    result.added > 0 ? `${result.added} added` : null,
    result.listedAgain > 0 ? `${result.listedAgain} put back on the list` : null,
    result.alreadyListed > 0 ? `${result.alreadyListed} were already on the list` : null,
  ].filter(Boolean);
  return `Saved to the wine list: ${parts.join(", ")}.`;
}

export function WineEntry({ account, businessId, venueId, venueName, cleared, maySend, onSaved }: { account: string; businessId: string; venueId: string; venueName: string; cleared: number; maySend: () => boolean; onSaved: () => void }) {
  const slot = `wines:${venueId}`;
  const [draft, setDraftState] = useState<Draft>(() => storedDraft(account, slot));
  const [typeOpen] = useState(() => draft.review.length === 0);
  // Rows left from an earlier visit are shown, not folded away.
  const [pasteOpen] = useState(() => draft.paste.trim() !== "");
  const answerGuard = useAnswerGuard();
  const [problems, setProblems] = useState<WineProblem[]>([]);
  const [busy, setBusy] = useState(false);
  /** Why something here was refused. An edit clears it. */
  const [message, setMessage] = useState<string | null>(null);
  /** What the last save answered. It may have gone through, so only the next save clears it. */
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [result, setResult] = useState<AddWinesResult | null>(null);
  const [typing, setTyping] = useState(false);
  const { reason, show } = useHeldReason();
  const waiting = draft.review.length > 0 || draft.paste.trim() !== "";
  // Wines this tab keeps don't hold the page, only signing out.
  useUnfinished(waiting, busy);
  useLeaveGuard(busy || waiting, () => {
    if (busy) { setMessage("Your wines are still being saved. Wait for the result."); show(); return true; }
    // The half-typed wine says why itself, and comes first.
    if (typing) return true;
    if (readDraft(account, slot) === JSON.stringify(draft)) return false;
    setMessage("This browser can't keep these wines while you're away. Save them, or remove them and clear the box, then leave.");
    show();
    return true;
  });

  function setDraft(next: Draft) {
    setDraftState(next);
    setMessage(null);
    saveDraft(account, slot, next.review.length === 0 && next.paste === "" ? null : JSON.stringify(next));
  }

  /** The rows a save leaves in the box. Clearing them while it is on its way empties this, so its answer can't bring them back. */
  const rowsLeft = useRef("");
  useOnClear(cleared, () => { rowsLeft.current = ""; setDraft({ paste: "", review: [] }); setProblems([]); setUnsaved(null); });

  function addToReview(items: Reviewed[], paste: string): WineProblem[] {
    const seen = new Set(draft.review.map((item) => wineIdentity(item.line)));
    const duplicates: WineProblem[] = [];
    const fresh = items.filter((item) => {
      const identity = wineIdentity(item.line);
      if (seen.has(identity)) { duplicates.push({ row: 0, text: `${item.line.producer}, ${item.line.wine}`, reason: "Already in the review list.", retry: false }); return false; }
      seen.add(identity);
      return true;
    });
    setResult(null);
    setDraft({ paste, review: [...draft.review, ...fresh] });
    return duplicates;
  }

  function readPaste() {
    const parsed = parseWineList(draft.paste);
    if (parsed.wines.length === 0 && parsed.problems.length === 0) { setProblems([]); setMessage("Paste at least one row first."); return; }
    setMessage(null);
    const kept = keptRows(parsed);
    const duplicates = addToReview(parsed.wines.map((wine) => ({ line: wine.line, assumedSize: wine.assumedSize })), kept.paste);
    setProblems([...kept.problems, ...duplicates]);
  }

  /** A wine typed by hand never clears the list of rows still to fix; it only adds a note if it was a repeat. */
  function addTyped(line: WineLine, assumedSize: boolean) {
    const duplicates = addToReview([{ line, assumedSize }], draft.paste);
    setProblems((current) => [...current.filter((problem) => problem.retry), ...duplicates]);
  }

  async function send() {
    if (busy || draft.review.length === 0) return;
    if (draft.review.length > SETUP_WINE_BATCH_LIMIT) { setMessage(`Send up to ${SETUP_WINE_BATCH_LIMIT} wines at a time. Remove some and send them next.`); return; }
    if (!maySend()) return;
    const body = { businessId, venueId, wines: draft.review.map((item) => item.line) };
    setBusy(true);
    setMessage(null);
    setUnsaved(null);
    const current = answerGuard();
    rowsLeft.current = draft.paste;
    const sent = await sendSetup("/api/pilot/setup/wines", addWinesResultSchema, { body: { requestKey: requestKeyFor(account, slot, body), ...body } });
    if (!current()) return;
    setBusy(false);
    settleRequestKey(account, slot, sent);
    setMessage(null);
    setUnsaved(sent.ok ? null : sent.message);
    if (!sent.ok) return;
    setDraft({ paste: rowsLeft.current, review: [] });
    setProblems((items) => items.filter((problem) => problem.retry));
    setResult(sent.data);
    onSaved();
  }

  const over = draft.review.length > SETUP_WINE_BATCH_LIMIT;
  return (
    <div className="grid gap-lg">
      <details className="rounded-card border border-rule p-md" open={typeOpen}>
        <summary className="flex min-h-11 cursor-pointer items-center text-control font-medium focus-ring">Type one wine</summary>
        <div className="mt-sm"><WineLineForm key={cleared} disabled={busy} onAdd={addTyped} onTyping={setTyping} /></div>
      </details>
      <details className="rounded-card border border-rule p-md" open={pasteOpen}>
        <summary className="flex min-h-11 cursor-pointer items-center text-control font-medium focus-ring">Paste a list</summary>
        <p className="mt-sm text-control text-ink-soft">Copy rows from a spreadsheet or a CSV file. Columns in this order: producer, wine, vintage, bottle size. A blank size is read as 750 ml; a blank vintage as not known.</p>
        <label className="mt-sm block text-control">Rows to read
          <textarea className={`${INPUT} min-h-40 py-xs font-mono text-control`} value={draft.paste} disabled={busy} placeholder={"Producer, Wine, Vintage, Size\nDomaine Example, Village Rouge, 2020, 750 ml"} onChange={(event) => setDraft({ ...draft, paste: event.target.value })} />
        </label>
        <PressButton className="mt-sm" disabled={busy || draft.paste.trim() === ""} onClick={readPaste}>Read these rows</PressButton>
      </details>

      {problems.length > 0 ? (
        <section aria-labelledby="wine-problems" className="rounded-card border border-risk-ink bg-risk-wash p-md">
          <h3 id="wine-problems" className="text-control font-medium text-risk-ink">{problems.length === 1 ? "1 row was not added" : `${problems.length} rows were not added`}</h3>
          {problems.some((problem) => problem.retry) ? <p className="text-control text-ink-soft">Rows to fix are left in the box above, under a row that names the columns. Fix them and read them again.</p> : null}
          <ul className="mt-xs grid gap-2xs text-control">
            {problems.map((problem, index) => <li key={`${problem.row}:${index}`}>{problem.row > 0 ? `Row ${problem.row}: ` : ""}<span className="break-words">{problem.text}</span> — {problem.reason}</li>)}
          </ul>
        </section>
      ) : null}

      {draft.review.length > 0 ? (
        <section aria-labelledby="wine-review">
          <h3 id="wine-review" className="font-serif text-subheading">Check before saving · {draft.review.length} {draft.review.length === 1 ? "wine" : "wines"}</h3>
          <p className="text-control text-ink-soft">Nothing is saved until you press the button below. These go on the list for {venueName}.</p>
          <ul className="mt-sm border-t border-rule">
            {draft.review.map((item, index) => (
              <li key={wineIdentity(item.line)} className="flex items-center justify-between gap-sm border-b border-rule py-xs">
                <span className="min-w-0 text-control">
                  <span className="block break-words font-medium">{item.line.producer} · {item.line.wine}</span>
                  <span className="block text-ink-soft">{describeVintage(item.line)} · {describeVolume(item.line.volumeMl)}{item.assumedSize ? " (size not given, 750 ml used)" : ""}</span>
                </span>
                <PressButton size="sm" disabled={busy} aria-label={`Remove ${item.line.producer} ${item.line.wine}`} onClick={() => setDraft({ ...draft, review: draft.review.filter((_, at) => at !== index) })}>Remove</PressButton>
              </li>
            ))}
          </ul>
          {over ? <p role="alert" className="mt-sm text-control text-risk-ink">Send up to {SETUP_WINE_BATCH_LIMIT} wines at a time. Remove {draft.review.length - SETUP_WINE_BATCH_LIMIT} and send them next.</p> : null}
          <PressButton tone="primary" size="lg" className="mt-md" busy={busy} disabled={over} onClick={() => void send()}>
            {busy ? "Saving…" : `Save ${draft.review.length} ${draft.review.length === 1 ? "wine" : "wines"} to the list`}
          </PressButton>
        </section>
      ) : null}
      {busy && draft.review.length === 0 && !message ? <p role="status" className="text-control text-ink-soft">Your wines are still being saved.</p> : null}
      {unsaved ? <p role="alert" className="text-control text-risk-ink">{unsaved}</p> : null}
      {message ? <p ref={reason} role="alert" className="text-control text-risk-ink">{message}</p> : null}
      {result ? <p role="status" className="rounded-card border border-ready-ink bg-ready-wash p-md text-control text-ready-ink">{resultLine(result)}</p> : null}
    </div>
  );
}
