"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../media/photo";
import { CARD } from "../setup/setup-api";
import { CellarOnly, Failed } from "./cellar-only";
import { FindBottle } from "./find-bottle";
import { forgetWords, wordsFor } from "./parting-words";
import { RackModel } from "./rack-model";
import { UnitForm } from "./unit-form";
import { filledWords, sizeWords, unitHref, whereWords } from "./unit-words";
import { useStorageRead, type Cellar } from "./use-storage";

/** A button that can't be used for a moment looks so, and keeps the focus. */
const OFF = "aria-disabled:translate-y-0 aria-disabled:cursor-not-allowed aria-disabled:border-rule aria-disabled:[background:var(--t-surface-sunken)] aria-disabled:text-ink-disabled aria-disabled:shadow-none aria-disabled:backdrop-blur-none";

/** The racks, fridges and bins of one cellar, and the way to add one. */
export function StorageList() {
  return <CellarOnly>{(cellar) => <Units cellar={cellar} />}</CellarOnly>;
}

function Units({ cellar }: { cellar: Cellar }) {
  const router = useRouter();
  const { value, refused, stale, reload } = useStorageRead({ view: "units", tenantId: cellar.tenantId }, cellar);
  const [adding, setAdding] = useState(false);
  /** What the page before had to say, until something is added. */
  const [words, setWords] = useState(() => wordsFor(cellar));
  const closed = useRef(false);
  const add = useRef<HTMLButtonElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const page = useRef<HTMLDivElement>(null);
  // The form that had the focus is gone.
  useEffect(() => { if (!adding && closed.current) add.current?.focus(); }, [adding]);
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

  if (adding) {
    const close = (again: boolean) => { closed.current = true; setAdding(false); if (again) reload(); };
    return <UnitForm cellar={cellar} onSaved={(unitId) => router.push(unitHref(cellar.tenantId, unitId))} onClose={close} />;
  }
  if (refused?.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
  if (!value) return refused ? <Failed words={refused.words} onRetry={reload} /> : <p role="status" className="text-control text-ink-soft">Loading your storage…</p>;
  function begin() {
    if (stale) return showWhy();
    setWords(null);
    setAdding(true);
  }
  return (
    <div ref={page} className="grid gap-lg">
      {refused ? <Failed words={refused.words} onRetry={reload} /> : null}
      {words ? <p ref={said} tabIndex={-1} className="wrap-anywhere text-control font-medium outline-none">{words}</p> : null}
      <FindBottle cellar={cellar} units={value.units} />
      {/* What is saved can be something else than this list: a rack may have been added although no answer came. */}
      <p role="status" className={stale && !refused ? "text-control text-ink-soft" : "sr-only"}>{stale && !refused ? "Loading what is saved…" : ""}</p>
      {value.units.length === 0
        ? stale ? null : <p className={`${CARD} text-control`}>Nothing here yet. Add a rack, a fridge or a bin. Then give each bottle a slot, so you can find it again.</p>
        : <ul className="grid gap-md">{value.units.map((unit) => <li key={unit.unitId}><UnitCard unit={unit} href={unitHref(cellar.tenantId, unit.unitId)} /></li>)}</ul>}
      <PressButton ref={add} tone="primary" className={`justify-self-start ${OFF}`} aria-disabled={stale || undefined} onClick={begin}>Add a rack, fridge or bin</PressButton>
    </div>
  );
}

function UnitCard({ unit, href }: { unit: StorageUnit; href: string }) {
  return (
    <Link href={href} onClick={guarded(href)} className="flex min-h-11 items-start gap-md rounded-card bg-surface p-md focus-ring">
      {/* The unit's own page says what the photo shows. Here it is small, and the words beside it name the unit. */}
      <span aria-hidden="true" className="block w-20 shrink-0">{unit.photo ? <Photo photo={{ ...unit.photo, description: null }} /> : <RackModel rows={unit.rows} />}</span>
      <span className="grid min-w-0 gap-2xs">
        <span className="wrap-anywhere font-serif text-subheading font-semibold">{unit.name}</span>
        <span className="wrap-anywhere text-control text-ink-soft">{whereWords(unit)}</span>
        <span className="text-control text-ink-soft">{sizeWords(unit.rows)}</span>
        <span className="text-control font-medium">{filledWords(unit)}</span>
      </span>
    </Link>
  );
}
