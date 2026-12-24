"use client";
import { useEffect, useId, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { cn } from "@/lib/utils";
import { packageWord } from "@/lib/pilot/package-words";
import type { AdviceCandidate } from "@/domains/pilot/advice/contract";
import { evidenceStatus } from "@/domains/pilot/advice/evaluate";
import type { WineMatch } from "@/domains/wine-knowledge/find-wines";
import { venueTimeInSentence } from "../today/venue-time";
import { SHORTLIST_LIMIT, hasTooManyFacts } from "./shortlist";
import { SUMMARY, evidenceWords, factsLine, sourceKindLabel, wineLabel } from "./discovery-words";
import { WhyMatch } from "./why-match";

export type Availability = { packageId: string; destination: string; checkedAt: string };
export type WineRowActions = {
  task: "pairing" | "occasion"; adviceOn: boolean; /** The advice request is open, so each wine shows its tick and the red button is there. */ adviceOpen: boolean;
  selectionIds: string[]; busy: boolean; blocked: boolean;
  destination: "service" | "collection"; availability: Availability | null; /** A stock check that failed, and why. */ checkError: { packageId: string; words: string } | null; canChooseForFacts: boolean;
  onToggle: (c: AdviceCandidate) => void; onCheck: (c: AdviceCandidate) => void; onContinue: (c: AdviceCandidate) => void;
  onChooseForFacts: (c: AdviceCandidate) => void;
};

/** One wine: its name, why it fits and how many are here. Opened, it is the piece on the screen, with its facts and its one next move. */
export function WineRow({ c, match, open, onOpen, ...p }: WineRowActions & { c: AdviceCandidate; match: WineMatch | undefined; open: boolean; onOpen: (open: boolean) => void }) {
  const status = evidenceStatus(c, p.task);
  const included = p.selectionIds.includes(c.packageId);
  const vintage = c.vintageYear ?? (c.vintageKind === "non_vintage" ? "NV" : "Vintage unknown");
  const available = p.availability?.packageId === c.packageId ? p.availability : null;
  const checkedAt = available ? venueTimeInSentence(available.checkedAt) : null;
  const off = p.busy || p.blocked;
  const panelId = useId();
  const row = useRef<HTMLElement>(null), pressed = useRef(false);
  const actions = useRef<HTMLDivElement>(null), checking = useRef(false);
  // Opening one wine closes another, which can move this one off a small screen.
  useEffect(() => {
    if (open && pressed.current) row.current?.scrollIntoView?.({ block: "nearest" });
    pressed.current = false;
  }, [open]);
  // The button is off while stock is checked, which drops the focus. It comes back unless the person moved on.
  useEffect(() => {
    if (off || !checking.current) return;
    checking.current = false;
    if (!document.activeElement || document.activeElement === document.body) actions.current?.querySelector("button")?.focus();
  }, [off]);
  // Closed, a wine chosen for advice still says when its facts stand in the way.
  const asking = open || p.adviceOpen;
  const warn = status !== "ready" && (p.adviceOpen || included);
  const counts = [
    [c.sealedPackages, `sealed ${packageWord(c.packageKind, c.sealedPackages)}`],
    [c.openBottles, `open ${packageWord(c.packageKind, c.openBottles)} with wine`],
  ] as const;

  return <article ref={row} className={cn("min-w-0", open ? "my-sm rounded-card bg-surface p-md" : "min-h-[76px] border-b border-rule-strong py-sm")}>
    <div className="relative">
      <div className="flex items-start justify-between gap-sm">
        <h3 className={cn("min-w-0 font-serif", open ? "text-[2rem] leading-none" : "text-[1.75rem] leading-[1.1]")}>
          {/* The button covers the whole top of the row, so a press anywhere on it opens the wine. */}
          <button type="button" aria-label={wineLabel(c)} aria-expanded={open} aria-controls={panelId} onClick={() => { pressed.current = !open; onOpen(!open); }} className="rounded-sm text-left wrap-anywhere focus-ring after:absolute after:inset-0">{c.wineName}</button>
        </h3>
        <ChevronDown size={24} strokeWidth={2} aria-hidden="true" className={cn("mt-3xs shrink-0 text-ink-soft motion-safe:transition-transform motion-safe:duration-200", open && "rotate-180")} />
      </div>
      <div className="mt-3xs flex flex-wrap gap-x-xs text-control text-ink-soft">
        <p>{c.producerName}<span aria-hidden="true"> ·</span></p>
        <p>{vintage} · <span className="tabular-nums">{c.volumeMl}</span> ml{c.packageKind ? ` ${packageWord(c.packageKind, 1)}` : ""}</p>
      </div>
      <div className="mt-3xs flex flex-wrap gap-x-md">
        {counts.map(([count, words]) => <p key={words} hidden={!open && count === 0} className="flex items-baseline gap-xs text-control">
          <strong className="font-serif text-heading-sm tabular-nums">{count}</strong>{" "}<span>{words}</span>
        </p>)}
      </div>
      {match ? <WhyMatch match={match} sources={open} /> : null}
    </div>
    {p.adviceOn ? <div hidden={!asking && !warn} className="mt-xs">
      <label hidden={!asking} className="flex min-h-11 items-center gap-sm text-control">
        <input type="checkbox" aria-label={`Ask about ${wineLabel(c)}`} aria-disabled={!included && (p.selectionIds.length >= SHORTLIST_LIMIT || hasTooManyFacts(c))} className="size-5 shrink-0" checked={included} disabled={off} onChange={() => p.onToggle(c)} />
        <span>Ask about this wine</span>
      </label>
      <p className={cn("text-control", warn || status === "conflicting_evidence" ? "rounded-md bg-risk-wash px-sm py-xs text-risk-ink" : "text-ink-soft")}>Wine facts: {evidenceWords(status)}{warn ? ". Advice can't rank this wine for this request." : ""}</p>
    </div> : null}
    <div id={panelId} hidden={!open} className="mt-sm motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0">
      {match?.reasons.length ? <details className="text-control"><summary className={SUMMARY}>All recorded facts</summary><RecordedFacts wine={c} /></details> : <RecordedFacts wine={c} />}
      {!c.evidence.length && <p className="text-control text-ink-soft">No wine facts recorded yet.</p>}
      <div ref={actions} className="mt-md flex flex-wrap items-start gap-sm">
        <PressButton size={available ? "md" : "lg"} tone={available || p.adviceOpen ? "secondary" : "primary"} className={available ? "" : "w-full sm:w-auto"} disabled={off} onClick={() => { checking.current = true; p.onCheck(c); }}>Check stock again</PressButton>
        {p.canChooseForFacts && <PressButton disabled={off} onClick={() => p.onChooseForFacts(c)}>Record facts for this wine</PressButton>}
        {available && <PressButton size="lg" tone={p.adviceOpen ? "secondary" : "primary"} className="w-full sm:w-auto" disabled={off} onClick={() => { checking.current = true; p.onContinue(c); }}>Continue to {p.destination}</PressButton>}
      </div>
    </div>
    {/* Outside the part that closes, and always there, so the result of a check is seen and read out either way. */}
    <p role="status" className={cn("text-control", available && "mt-sm")}>{available ? <><span className="sr-only">{wineLabel(c)}: </span>In stock {checkedAt ? `as of ${checkedAt}` : "when checked"}. {p.destination === "service" ? "Service" : "The collection"} checks again before anything changes.</> : null}</p>
    {p.checkError?.packageId === c.packageId ? <p role="alert" className="mt-sm break-words rounded-md bg-risk-wash px-md py-sm text-control text-risk-ink"><span className="sr-only">{wineLabel(c)}: </span>{p.checkError.words}</p> : null}
  </article>;
}

function RecordedFacts({ wine }: { wine: AdviceCandidate }) {
  return wine.evidence.map(e => <div key={e.assertionId} className="mt-xs text-control first:mt-0">
    <p>{factsLine(e.facts)}</p>
    <p className="text-grey">{sourceKindLabel(e.sourceKind)} · {e.sourceRef} · noted {venueTimeInSentence(e.observedAt) ?? "on an unknown date"}</p>
  </div>);
}
