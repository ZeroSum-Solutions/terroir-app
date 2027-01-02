"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StorageCommand, StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../media/photo";
import { CARD } from "../setup/setup-api";
import { CellarOnly, Failed, OFF } from "./cellar-only";
import { FindBottle } from "./find-bottle";
import { forgetWords, wordsFor } from "./parting-words";
import { RackModel } from "./rack-model";
import {
  buildStorageFilterMetadata,
  indexStorageUnits,
  selectStorageUnits,
  StorageCapacitySummary,
  StorageUnitFilters,
  summarizeStorageCapacity,
  UNIT_FILTER_MIN_UNITS,
  UnitFillMeter,
  type StorageLookFilter,
  type StoragePlaceChoice,
  type StorageSortOrder,
  type StorageSpaceFilter,
} from "./unit-filters";
import { UnitForm } from "./unit-form";
import { count, filledWords, sizeWords, unitHref, whereWords } from "./unit-words";
import { useStorageRead, type Cellar } from "./use-storage";

const LazyCutoutStudio = dynamic(
  () => import("./twin/cutout-studio").then((mod) => mod.CutoutStudio),
  { ssr: false, loading: () => <p role="status" className="text-control text-ink-soft">Loading 3D cutout studio…</p> },
);

/** The racks, fridges and bins of one cellar, and the way to add one. */
export function StorageList() {
  return <CellarOnly>{(cellar) => <Units cellar={cellar} />}</CellarOnly>;
}

function Units({ cellar }: { cellar: Cellar }) {
  const router = useRouter();
  const { value, refused, stale, reload } = useStorageRead({ view: "units", tenantId: cellar.tenantId }, cellar);
  const [form, setForm] = useState<"none" | "open" | "aside">("none");
  const [studioOpen, setStudioOpen] = useState(false);
  const [spaceFilter, setSpaceFilter] = useState<StorageSpaceFilter>("all");
  const [lookFilter, setLookFilter] = useState<StorageLookFilter>("all");
  const [placeFilter, setPlaceFilter] = useState<StoragePlaceChoice | null>(null);
  const [sortOrder, setSortOrder] = useState<StorageSortOrder>("added");
  /** The rack that may have been saved, and what was in the list before it was sent. */
  const [unclear, setUnclear] = useState<{ command: StorageCommand | null; before: string[] } | null>(null);
  /** What the page before had to say, until something is added. */
  const [words, setWords] = useState(() => wordsFor(cellar));
  const closed = useRef(false);
  const studioClosed = useRef(false);
  const add = useRef<HTMLButtonElement>(null);
  const studioBtn = useRef<HTMLButtonElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const unitsHeading = useRef<HTMLHeadingElement>(null);
  const sortSelect = useRef<HTMLSelectElement>(null);
  const filterHadFocus = useRef(false);
  const wasVisible = useRef({ controls: false, space: false, look: false, place: false });
  const isOpen = form === "open";
  const units = value?.units;
  const indexed = useMemo(() => indexStorageUnits(units ?? []), [units]);
  const summary = useMemo(() => summarizeStorageCapacity(indexed), [indexed]);
  const criteria = useMemo(() => ({ space: spaceFilter, look: lookFilter, place: placeFilter }), [spaceFilter, lookFilter, placeFilter]);
  const filterMeta = useMemo(() => buildStorageFilterMetadata(indexed, summary, criteria), [indexed, summary, criteria]);
  const visibleUnits = useMemo(() => selectStorageUnits(indexed, criteria, sortOrder), [indexed, criteria, sortOrder]);
  const hasFilters = spaceFilter !== "all" || lookFilter !== "all" || placeFilter !== null;
  const hasActiveControls = hasFilters || sortOrder !== "added";
  const showSummary = !isOpen && value !== null && indexed.length >= UNIT_FILTER_MIN_UNITS;
  const showControls = !isOpen && value !== null && (indexed.length >= UNIT_FILTER_MIN_UNITS || (indexed.length > 0 && hasActiveControls));
  // The form that had the focus is gone. The button can go too, when the list is refused.
  const isRefused = value === null && refused !== null;
  useEffect(() => {
    const at = document.activeElement;
    // A form that is kept is only hidden, and can still have it.
    if (isOpen || !closed.current || (at && at !== document.body && !at.closest("[hidden]"))) return;
    (add.current ?? page.current)?.focus();
  }, [isOpen, isRefused]);
  // If the filter bar or an individual filter control disappears while focused, move focus to a surviving control instead of dropping to body.
  useEffect(() => {
    const next = {
      controls: showControls,
      space: showControls && filterMeta.showSpaceChips,
      look: showControls && filterMeta.showLookChips,
      place: showControls && filterMeta.showPlaceSelect,
    };
    const prev = wasVisible.current;
    wasVisible.current = next;
    const anyCollapsed =
      (prev.controls && !next.controls) ||
      (prev.space && !next.space) ||
      (prev.look && !next.look) ||
      (prev.place && !next.place);
    if (!anyCollapsed || isOpen) return;
    const hadFocus = filterHadFocus.current;
    if (!next.controls) filterHadFocus.current = false;
    if (!hadFocus) return;
    const at = document.activeElement;
    if (!at || at === document.body) {
      const target = (next.controls ? sortSelect.current : null) ?? unitsHeading.current ?? add.current ?? page.current;
      target?.focus();
    }
  }, [showControls, filterMeta.showSpaceChips, filterMeta.showLookChips, filterMeta.showPlaceSelect, isOpen]);
  /** Why nothing can be added now. It can stand above a long list. */
  const showWhy = () => page.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
  // Without a word the person would take the old list for what is saved.
  const unread = stale && refused !== null;
  useEffect(() => { if (unread && document.activeElement === add.current) showWhy(); }, [unread]);
  const loaded = value !== null;
  useEffect(() => {
    if (!loaded) return;
    forgetWords();
    said.current?.focus();
  }, [loaded]);

  // Once the list shows it, the form that sent it has nothing more to say. Until then a second one could be saved beside it.
  const isThere = form === "aside" && !stale && value !== null && value.units.some((unit) => !unclear?.before.includes(unit.unitId) && isOf(unclear?.command ?? null, unit));
  if (isThere) setForm("none");
  function begin() {
    if (stale) return showWhy();
    setWords(null);
    // The one that isn't known yet keeps its form, with the list from before it was sent.
    if (form !== "aside") setUnclear({ command: null, before: (value?.units ?? []).map(({ unitId }) => unitId) });
    setForm("open");
  }
  const close = (again: boolean, command: StorageCommand | null) => {
    closed.current = true;
    setUnclear((last) => ({ before: last?.before ?? [], command }));
    setForm(command ? "aside" : "none");
    if (again) reload();
  };
  function clearFilters() {
    setSpaceFilter("all");
    setLookFilter("all");
    setPlaceFilter(null);
    setSortOrder("added");
    filterHadFocus.current = false;
    unitsHeading.current?.focus();
  }
  const filterStatusText = (() => {
    if (!value || indexed.length === 0 || !hasActiveControls) return "";
    if (visibleUnits.length === 0) return "No units match your current filters.";
    const orderLabel = sortOrder === "open" ? "most open slots" : sortOrder === "filled" ? "most filled" : "";
    if (hasFilters) {
      return `Showing ${count(visibleUnits.length, "unit", "units")} of ${indexed.length.toLocaleString("en")}${orderLabel ? `, sorted by ${orderLabel}` : ""}.`;
    }
    return `Sorted ${count(visibleUnits.length, "unit", "units")} by ${orderLabel}.`;
  })();
  useEffect(() => {
    if (studioOpen || !studioClosed.current) return;
    studioClosed.current = false;
    studioBtn.current?.focus();
  }, [studioOpen]);
  return (
    <>
      {studioOpen ? <LazyCutoutStudio onClose={() => { studioClosed.current = true; setStudioOpen(false); }} /> : null}
      {form === "none" ? null : (
        <div hidden={!isOpen || studioOpen}><UnitForm cellar={cellar} aside={!isOpen} onSaved={(unitId) => router.push(unitHref(cellar.tenantId, unitId))} onClose={close} /></div>
      )}
      {isOpen ? null : <div ref={page} tabIndex={-1} hidden={studioOpen} className="outline-none">{list()}</div>}
    </>
  );

  function list() {
    if (refused?.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
    if (!value) return refused ? <Failed words={refused.words} onRetry={reload} /> : <p role="status" className="text-control text-ink-soft">Loading your storage…</p>;
    return (
      <div className="grid gap-lg">
        {refused ? <Failed words={refused.words} onRetry={reload} /> : null}
        {words ? <p ref={said} tabIndex={-1} className="wrap-anywhere text-control font-medium outline-none">{words}</p> : null}
        {value.units.length > 0 ? <FindBottle cellar={cellar} units={value.units} /> : null}
        {showSummary ? <StorageCapacitySummary summary={summary} /> : null}
        {showControls ? (
          <div
            onFocusCapture={() => { filterHadFocus.current = true; }}
            onBlurCapture={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                filterHadFocus.current = false;
              }
            }}
          >
            <StorageUnitFilters
              sortRef={sortSelect}
              criteria={criteria}
              sortOrder={sortOrder}
              meta={filterMeta}
              hasActiveControls={hasActiveControls}
              hasMatches={visibleUnits.length > 0}
              onSpace={setSpaceFilter}
              onLook={setLookFilter}
              onPlace={setPlaceFilter}
              onSort={setSortOrder}
              onClearAll={clearFilters}
            />
          </div>
        ) : null}
        {/* What is saved can be something else than this list: a rack may have been added although no answer came. */}
        <p role="status" className={stale && !refused ? "text-control text-ink-soft" : "sr-only"}>{stale && !refused ? "Loading what is saved…" : ""}</p>
        <p aria-live="polite" aria-atomic="true" className={filterStatusText ? "text-control text-ink-soft" : "sr-only"}>{filterStatusText}</p>
        {value.units.length === 0
          ? stale ? null : <p className={`${CARD} text-control`}>Nothing here yet. Add a rack, a fridge or a bin. Then give each bottle a slot, so you can find it again.</p>
          : (
            <div className="grid gap-md">
              <h2
                ref={unitsHeading}
                tabIndex={-1}
                className={showSummary || hasActiveControls ? "font-serif text-subheading outline-none" : "sr-only outline-none"}
              >
                Your units
              </h2>
              {visibleUnits.length === 0 ? (
                <div className={`${CARD} grid justify-items-start gap-md`}>
                  <p className="text-control">No units match your current filters.</p>
                  <PressButton size="sm" onClick={clearFilters}>Clear filters</PressButton>
                </div>
              ) : (
                <ul className="grid gap-md">
                  {visibleUnits.map((item) => (
                    <li key={item.unit.unitId}>
                      <UnitCard unit={item.unit} fillPercent={item.fillPercent} href={unitHref(cellar.tenantId, item.unit.unitId)} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        {/* With a rack there is something else to do first: to find a bottle, or to go in. */}
        <div className="flex flex-wrap gap-sm">
          <PressButton ref={add} tone={value.units.length === 0 ? "primary" : "secondary"} className={`justify-self-start ${OFF}`} aria-disabled={stale || undefined} onClick={begin}>Add a rack, fridge or bin</PressButton>
          <PressButton ref={studioBtn} tone="secondary" onClick={() => setStudioOpen(true)}>3D cutout studio</PressButton>
        </div>
      </div>
    );
  }
}

/** Whether this rack is the one that the command would add. */
const isOf = (command: StorageCommand | null, unit: StorageUnit) => command?.kind === "create_unit" && command.name === unit.name && command.look === unit.look && command.placeId === unit.place.placeId;

function UnitCard({ unit, fillPercent, href }: { unit: StorageUnit; fillPercent: number; href: string }) {
  return (
    <Link href={href} onClick={guarded(href)} className={`${CARD} flex min-h-11 items-start gap-md focus-ring`}>
      {/* The unit's own page says what the photo shows. Here it is small, and the words beside it name the unit. */}
      <span aria-hidden="true" className="block w-20 shrink-0">{unit.photo ? <Photo photo={{ ...unit.photo, description: null }} /> : <RackModel rows={unit.rows} />}</span>
      <span className="grid min-w-0 flex-1 gap-2xs">
        <span className="wrap-anywhere font-serif text-subheading font-semibold underline">{unit.name}</span>
        <span className="wrap-anywhere text-control text-ink-soft">{whereWords(unit)}</span>
        <span className="text-control text-ink-soft">{sizeWords(unit.rows)}</span>
        <span className="text-control font-medium">{filledWords(unit)}</span>
        <UnitFillMeter fillPercent={fillPercent} />
      </span>
    </Link>
  );
}
