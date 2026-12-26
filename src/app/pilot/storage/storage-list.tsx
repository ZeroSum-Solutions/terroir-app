"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StorageCommand, StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../media/photo";
import { CARD } from "../setup/setup-api";
import { CellarOnly, Failed, OFF } from "./cellar-only";
import { FindBottle } from "./find-bottle";
import { forgetWords, wordsFor } from "./parting-words";
import { RackModel } from "./rack-model";
import { UnitForm } from "./unit-form";
import { filledWords, sizeWords, unitHref, whereWords } from "./unit-words";
import { useStorageRead, type Cellar } from "./use-storage";

/** The racks, fridges and bins of one cellar, and the way to add one. */
export function StorageList() {
  return <CellarOnly>{(cellar) => <Units cellar={cellar} />}</CellarOnly>;
}

function Units({ cellar }: { cellar: Cellar }) {
  const router = useRouter();
  const { value, refused, stale, reload } = useStorageRead({ view: "units", tenantId: cellar.tenantId }, cellar);
  const [form, setForm] = useState<"none" | "open" | "aside">("none");
  /** The rack that may have been saved, and what was in the list before it was sent. */
  const [unclear, setUnclear] = useState<{ command: StorageCommand | null; before: string[] } | null>(null);
  /** What the page before had to say, until something is added. */
  const [words, setWords] = useState(() => wordsFor(cellar));
  const closed = useRef(false);
  const add = useRef<HTMLButtonElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const isOpen = form === "open";
  // The form that had the focus is gone. The button can go too, when the list is refused.
  const isRefused = value === null && refused !== null;
  useEffect(() => {
    const at = document.activeElement;
    // A form that is kept is only hidden, and can still have it.
    if (isOpen || !closed.current || (at && at !== document.body && !at.closest("[hidden]"))) return;
    (add.current ?? page.current)?.focus();
  }, [isOpen, isRefused]);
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
  return (
    <>
      {form === "none" ? null : (
        <div hidden={!isOpen}><UnitForm cellar={cellar} aside={!isOpen} onSaved={(unitId) => router.push(unitHref(cellar.tenantId, unitId))} onClose={close} /></div>
      )}
      {isOpen ? null : <div ref={page} tabIndex={-1} className="outline-none">{list()}</div>}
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
        {/* What is saved can be something else than this list: a rack may have been added although no answer came. */}
        <p role="status" className={stale && !refused ? "text-control text-ink-soft" : "sr-only"}>{stale && !refused ? "Loading what is saved…" : ""}</p>
        {value.units.length === 0
          ? stale ? null : <p className={`${CARD} text-control`}>Nothing here yet. Add a rack, a fridge or a bin. Then give each bottle a slot, so you can find it again.</p>
          : <ul className="grid gap-md">{value.units.map((unit) => <li key={unit.unitId}><UnitCard unit={unit} href={unitHref(cellar.tenantId, unit.unitId)} /></li>)}</ul>}
        {/* With a rack there is something else to do first: to find a bottle, or to go in. */}
        <PressButton ref={add} tone={value.units.length === 0 ? "primary" : "secondary"} className={`justify-self-start ${OFF}`} aria-disabled={stale || undefined} onClick={begin}>Add a rack, fridge or bin</PressButton>
      </div>
    );
  }
}

/** Whether this rack is the one that the command would add. */
const isOf = (command: StorageCommand | null, unit: StorageUnit) => command?.kind === "create_unit" && command.name === unit.name && command.look === unit.look && command.placeId === unit.place.placeId;

function UnitCard({ unit, href }: { unit: StorageUnit; href: string }) {
  return (
    <Link href={href} onClick={guarded(href)} className={`${CARD} flex min-h-11 items-start gap-md focus-ring`}>
      {/* The unit's own page says what the photo shows. Here it is small, and the words beside it name the unit. */}
      <span aria-hidden="true" className="block w-20 shrink-0">{unit.photo ? <Photo photo={{ ...unit.photo, description: null }} /> : <RackModel rows={unit.rows} />}</span>
      <span className="grid min-w-0 gap-2xs">
        <span className="wrap-anywhere font-serif text-subheading font-semibold underline">{unit.name}</span>
        <span className="wrap-anywhere text-control text-ink-soft">{whereWords(unit)}</span>
        <span className="text-control text-ink-soft">{sizeWords(unit.rows)}</span>
        <span className="text-control font-medium">{filledWords(unit)}</span>
      </span>
    </Link>
  );
}
