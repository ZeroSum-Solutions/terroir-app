"use client";

import Link from "next/link";

import type { StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../media/photo";
import { CARD } from "../setup/setup-api";
import { CellarOnly, Failed } from "./cellar-only";
import { filledWords, sizeWords, unitHref, whereWords } from "./unit-words";
import { useStorageRead, type Cellar } from "./use-storage";

/** The racks, fridges and bins of one cellar. */
export function StorageList() {
  return <CellarOnly>{(cellar) => <Units cellar={cellar} />}</CellarOnly>;
}

function Units({ cellar }: { cellar: Cellar }) {
  const { value, refused, reload } = useStorageRead({ view: "units", tenantId: cellar.tenantId }, cellar);
  if (refused?.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
  if (!value) return refused ? <Failed words={refused.words} onRetry={reload} /> : <p role="status" className="text-control text-ink-soft">Loading your storage…</p>;
  return (
    <div className="grid gap-lg">
      {refused ? <Failed words={refused.words} onRetry={reload} /> : null}
      {value.units.length === 0
        ? <p className={`${CARD} text-control`}>Nothing here yet.</p>
        : <ul className="grid gap-md">{value.units.map((unit) => <li key={unit.unitId}><UnitCard unit={unit} href={unitHref(cellar.tenantId, unit.unitId)} /></li>)}</ul>}
    </div>
  );
}

function UnitCard({ unit, href }: { unit: StorageUnit; href: string }) {
  return (
    <Link href={href} onClick={guarded(href)} className="flex min-h-11 items-start gap-md rounded-card bg-surface p-md focus-ring">
      {/* The unit's own page says what the photo shows. Here it is small, and the words beside it name the unit. */}
      {unit.photo ? <span aria-hidden="true" className="block w-20 shrink-0"><Photo photo={{ ...unit.photo, description: null }} /></span> : null}
      <span className="grid min-w-0 gap-2xs">
        <span className="wrap-anywhere font-serif text-subheading font-semibold">{unit.name}</span>
        <span className="wrap-anywhere text-control text-ink-soft">{whereWords(unit)}</span>
        <span className="text-control text-ink-soft">{sizeWords(unit.rows)}</span>
        <span className="text-control font-medium">{filledWords(unit)}</span>
      </span>
    </Link>
  );
}
