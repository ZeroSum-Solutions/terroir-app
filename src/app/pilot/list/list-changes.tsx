"use client";

import { useEffect, useRef, useState } from "react";
import { ActionDialog } from "@/components/action-dialog";
import { PressButton } from "@/components/terroir-ui/press-button";
import { listChangeResultSchema, wineWords, type ListChange, type ListChangeResult, type ListRow } from "@/domains/pilot/list/contract";
import { wineLineSchema, type WineLine } from "@/domains/setup/onboarding-contract";
import { describeVintage, describeVolume, parseVintage, parseVolume } from "@/domains/setup/wine-csv";
import { CARD, INPUT, requestKeyFor, sendSetup, settleRequestKey, useAnswerGuard, useLeaveGuard } from "../setup/setup-api";
import { LIST_URL, outcomeUnknown, UNKNOWN_WORDS, type VenueChoice } from "./list-api";

const STOCK_WORDS = "Bottles already here stay in stock under the old name.";
type Body = Omit<Extract<ListChange, { action: "remove" | "put_back" }>, "requestKey"> | Omit<Extract<ListChange, { action: "replace" }>, "requestKey">;
type Shared = { account: string; venue: VenueChoice; row: ListRow; onDone: (result: ListChangeResult) => void; onStale: (message: string) => void; onClose: () => void };

/** Sends one change. The same change sent again keeps its key, so an unclear answer never saves twice. */
function useListChange({ account, onDone, onStale }: Pick<Shared, "account" | "onDone" | "onStale">) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const answerGuard = useAnswerGuard();
  async function send(body: Body) {
    const current = answerGuard();
    setBusy(true);
    setMessage(null);
    const sent = await sendSetup(LIST_URL, listChangeResultSchema, { body: { requestKey: requestKeyFor(account, "list-change", body), ...body } });
    if (!current()) return;
    settleRequestKey(account, "list-change", sent);
    if (sent.ok) return onDone(sent.data);
    if (sent.code === "LIST_CHANGED") return onStale(sent.message);
    setMessage(outcomeUnknown(sent) ? UNKNOWN_WORDS : sent.message);
    setBusy(false);
  }
  return { busy, message, send, clear: () => setMessage(null) };
}

export function RemoveDialog(props: Shared) {
  const change = useListChange(props);
  return (
    <ActionDialog open title={`Remove ${props.row.wine}?`} description={`${wineWords(props.row)} leaves the list, and no new delivery of it can be recorded. ${STOCK_WORDS}`}
      confirmLabel={change.busy ? "Removing…" : "Remove from the list"} busy={change.busy} onClose={props.onClose}
      onConfirm={() => void change.send({ action: "remove", ...props.venue, approvalId: props.row.approvalId })}>
      <p className="text-control text-ink-soft">To correct an old delivery of it later, put it back first. You can do that at any time under Removed.</p>
      {change.message ? <p role="alert" className="mt-sm text-control text-risk-ink">{change.message}</p> : null}
    </ActionDialog>
  );
}

export function PutBackDialog(props: Shared) {
  const change = useListChange(props);
  return (
    <ActionDialog open tone="neutral" title={`Put ${props.row.wine} back?`} description={`${wineWords(props.row)} is on the list again and can be delivered. Its last prices come back with it.`}
      confirmLabel={change.busy ? "Putting back…" : "Put back on the list"} busy={change.busy} onClose={props.onClose}
      onConfirm={() => void change.send({ action: "put_back", ...props.venue, approvalId: props.row.approvalId })}>
      {change.message ? <p role="alert" className="text-control text-risk-ink">{change.message}</p> : null}
    </ActionDialog>
  );
}

/** Starts from the wine as it is, so only the mistake needs typing. */
export function ReplaceForm(props: Shared) {
  const { row } = props;
  const [start] = useState({ producer: row.producer, wine: row.wine, vintage: row.vintageKind === "unknown" ? "" : describeVintage({ vintageKind: row.vintageKind, vintageYear: row.vintageYear ?? undefined }), size: describeVolume(row.volumeMl) });
  const [fields, setFields] = useState(start);
  const [problem, setProblem] = useState<string | null>(null);
  const [wine, setWine] = useState<WineLine | null>(null);
  const change = useListChange(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useLeaveGuard(change.busy || (Object.keys(start) as (keyof typeof start)[]).some((name) => fields[name] !== start[name]));

  function check() {
    const vintage = parseVintage(fields.vintage), volume = parseVolume(fields.size);
    if (!vintage) return setProblem("Use a year such as 2019, NV for non-vintage, or leave the vintage blank if you don't know it.");
    if (volume === "invalid" || volume === null) return setProblem("Use a bottle size such as 750 ml or 1.5 L.");
    const line = wineLineSchema.safeParse({ producer: fields.producer, wine: fields.wine, ...vintage, volumeMl: volume });
    if (!line.success) return setProblem("Give the producer and the wine a name.");
    setProblem(null);
    change.clear();
    setWine(line.data);
  }
  const box = (name: keyof typeof fields, label: string, hint?: string) => (
    <label className="block text-control">{label}{hint ? <span className="block text-caption text-ink-soft">{hint}</span> : null}
      <input className={INPUT} value={fields[name]} maxLength={name === "vintage" || name === "size" ? 20 : 200} onChange={(event) => setFields({ ...fields, [name]: event.target.value })} />
    </label>
  );
  return (
    <section className={CARD} aria-labelledby="replace-title">
      <h2 id="replace-title" ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">Correct a wine</h2>
      <p className="mt-xs text-control text-ink-soft break-words">Now on the list: {wineWords(row)}. The corrected wine takes its place.</p>
      <form className="mt-md grid gap-sm sm:grid-cols-2" noValidate onSubmit={(event) => { event.preventDefault(); check(); }}>
        {box("producer", "Producer")}{box("wine", "Wine")}{box("vintage", "Vintage", "A year, NV, or blank if not known")}{box("size", "Bottle size", "Such as 750 ml, 375 ml or 1.5 L")}
        {problem ? <p role="alert" className="text-control text-risk-ink sm:col-span-2">{problem}</p> : null}
        <div className="flex flex-wrap gap-sm sm:col-span-2"><PressButton type="submit" tone="primary">Check the correction</PressButton><PressButton onClick={props.onClose}>Cancel</PressButton></div>
      </form>
      {wine ? (
        <ActionDialog open tone="neutral" title="Replace this wine?" description={`${STOCK_WORDS} New deliveries use the corrected wine.`} confirmLabel={change.busy ? "Replacing…" : "Replace"}
          busy={change.busy} onClose={() => setWine(null)} onConfirm={() => void change.send({ action: "replace", ...props.venue, approvalId: row.approvalId, wine })}>
          <p className="text-control break-words">Old: {wineWords(row)}<span className="block font-semibold">New: {wineWords({ ...wine, vintageYear: wine.vintageYear ?? null })}</span></p>
          {change.message ? <p role="alert" className="mt-sm text-control text-risk-ink">{change.message}</p> : null}
        </ActionDialog>
      ) : null}
    </section>
  );
}
