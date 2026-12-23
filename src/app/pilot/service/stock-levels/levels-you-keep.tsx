"use client";

import { useEffect, useEffectEvent, useId, useState, type ReactNode } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { wineLabel } from "@/domains/agents/tools/labels";
import type { StockLevel } from "@/domains/pilot/stock-levels/contract";
import { useRetryOnReconnect } from "../../shell/connection-notice";
import { MoreSection } from "../service-more";
import { KeepAtLeast, useSessionChanges } from "./keep-at-least";
import { levelWords, onLevelChange, readLevels, type LevelsRead, type LevelVenue } from "./levels-api";

/**
 * Every wine of the venue that has a level, also one with no stock left, each with its own "Keep at least". It is its
 * own section and shows nothing to someone who may not set levels here.
 */
export function LevelsYouKeep({ actorUserId, businessId, venueId }: { actorUserId: string; businessId: string; venueId: string }) {
  const session = useSessionChanges();
  return <LevelList key={[session, actorUserId, businessId, venueId].join(":")} venue={{ account: actorUserId, businessId, venueId }} />;
}

function LevelList({ venue }: { venue: LevelVenue }) {
  const [asked] = useState(venue);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<LevelsRead | null>(null);
  const [open, setOpen] = useState<StockLevel | null>(null);
  const again = () => setAttempt((value) => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    void readLevels(asked, controller.signal).then((answer) => {
      // A list that is on screen stays when a later read fails.
      if (!controller.signal.aborted) setRead((shown) => (answer.kind === "failed" && shown?.kind === "ready" ? shown : answer));
    });
    return () => controller.abort();
  }, [asked, attempt]);
  const refresh = useEffectEvent(again);
  useEffect(() => {
    const returned = () => refresh();
    window.addEventListener("terroir:session-changed", returned);
    const quiet = onLevelChange(asked.venueId, returned);
    return () => { window.removeEventListener("terroir:session-changed", returned); quiet(); };
  }, [asked]);
  useRetryOnReconnect(read?.kind === "failed", again);

  if (!read || read.kind === "hidden") return null;
  if (read.kind === "failed") return <Section>
    <p role="status" className="text-control text-ink-soft">The levels you keep can’t be loaded right now.</p>
    <PressButton className="mt-xs" onClick={() => { setRead(null); again(); }}>Try again</PressButton>
  </Section>;
  // A level cleared here leaves the list, but its row stays while it is open, so the answer can be read.
  const levels = open && !read.levels.some((level) => level.packageId === open.packageId) ? [...read.levels, { ...open, minPackages: null }] : read.levels;
  const rows = levels.map((level) => ({ level, label: wineLabel(level) })).sort((a, b) => a.label.localeCompare(b.label, "en"));
  return <Section count={read.levels.length}>
    {rows.length === 0 ? <p className="text-control text-ink-soft">No wine has a level yet. Open a wine under “Stock by wine” to set one.</p>
      : <ul aria-label="Wines with a level" className="grid gap-sm">{rows.map(({ level, label }) => <LevelRow key={level.packageId} venue={asked} level={level} label={label}
        expanded={open?.packageId === level.packageId} toggle={() => setOpen((shown) => (shown?.packageId === level.packageId ? null : level))} />)}</ul>}
  </Section>;
}

function Section({ count, children }: { count?: number; children: ReactNode }) {
  return <MoreSection title={count === undefined ? "Levels you keep" : `Levels you keep (${count})`} hint="How much sealed stock to keep of each wine, also when none is left.">{children}</MoreSection>;
}

function LevelRow({ venue, level, label, expanded, toggle }: { venue: LevelVenue; level: StockLevel; label: string; expanded: boolean; toggle: () => void }) {
  const panel = useId();
  return <li className="min-w-0 rounded-card border border-rule p-sm">
    <div className="flex flex-wrap items-center justify-between gap-sm">
      <div className="min-w-0 flex-1">
        <p className="break-words text-control font-medium">{label}</p>
        <p className="text-control text-ink-soft">{level.minPackages === null ? "No level" : `Keep ${levelWords(level)}`}</p>
      </div>
      <PressButton aria-expanded={expanded} aria-controls={expanded ? panel : undefined} onClick={toggle}>{expanded ? "Close" : "Change"}<span className="sr-only"> the level of {label}</span></PressButton>
    </div>
    {expanded ? <div id={panel}><KeepAtLeast actorUserId={venue.account} businessId={venue.businessId} venueId={venue.venueId} packageId={level.packageId} /></div> : null}
  </li>;
}
