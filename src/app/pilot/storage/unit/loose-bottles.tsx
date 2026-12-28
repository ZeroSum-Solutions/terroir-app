"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { slotName, type Address, type StorageUnit } from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { INPUT } from "../../setup/setup-api";
import { MoreBottles } from "../more-bottles";
import { byWine, goesOn, openingName, sameSlot, shortWords, type Move } from "../slots";
import { collectionHref, count } from "../unit-words";
import { useBottlePages, useSearch } from "../use-bottle-pages";
import type { Cellar } from "../use-storage";

const WRONG = "mt-xs rounded-md bg-risk-wash p-sm text-control text-risk-ink";

/**
 * The bottles without a slot in the place of the unit, by wine. One goes in the first free slot, and more go in the next ones too.
 * `deep` names the free slots of this opening when it holds bottles one behind the other, so the person can say which one is first.
 */
export function LooseBottles({ cellar, unit, place, free, deep, arrange }: {
  cellar: Cellar; unit: StorageUnit; place: string; free: Address[]; deep: { slot: Address; name: string }[]; arrange: (moves: Move[], words: string) => void;
}) {
  const [text, setText] = useState("");
  const [typed, setTyped] = useState("1");
  /** Another phone can fill the slot that was chosen. Then the person chooses again. */
  const [depth, setDepth] = useState(deep[0]?.slot.place ?? null);
  const search = useSearch(text);
  const pages = useBottlePages({ view: "loose", tenantId: cellar.tenantId, id: unit.unitId, ...(search && { text: search }) }, cellar);
  const found = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const { rows, next, old, refused } = pages;
  const chosen = deep.find(({ slot }) => slot.place === depth)?.slot;
  const gone = deep.length > 0 && !chosen;
  /** The question stays once it was asked, also when one slot is left to choose. */
  const [kept, setKept] = useState(false);
  if ((gone || deep.length > 1) && !kept) setKept(true);
  const slots = chosen ? [chosen, ...free.filter((slot) => !sameSlot(slot, chosen))] : free;
  // With one slot left there is nothing to type, whatever was typed before.
  const many = free.length === 1 ? 1 : /^\d{1,3}$/.test(typed.trim()) && Number(typed) >= 1 && Number(typed) <= free.length ? Number(typed) : null;
  const wines = byWine(rows ?? []);
  /** Where they go, in the order in which they are sent. */
  const going = slots.slice(0, many ?? 1).map((slot) => slotName(unit.rows, slot));
  /** A pile takes more than one, and every other slot has its own name. */
  const stops = [...new Set(going)];
  const piled = stops.length < going.length;
  const stop = (name: string) => (piled ? `${going.filter((one) => one === name).length} in ${name}` : name);
  const order = going.length === 1 ? `It goes in ${going[0]}.` : stops.length === 1 ? `They all go in ${going[0]}.` : `They go in this order: ${stops.slice(0, 3).map(stop).join("; ")}${stops.length > 3 ? `; and on, to the right and then down, as far as ${stops.at(-1)}` : ""}.`;
  const collection = <Link href={collectionHref(cellar.tenantId)} onClick={guarded(collectionHref(cellar.tenantId))} className="inline-flex min-h-11 items-center underline focus-ring">your collection</Link>;

  function put({ rows: loose }: (typeof wines)[number]) {
    const words = shortWords(loose.at(-1)!);
    const sent = loose.slice(0, many ?? 1);
    const moves = sent.map(({ bottle }, index) => ({ bottleId: bottle.bottleId, from: null, to: slots[index] }));
    const [first, last] = [openingName(slots[0]), openingName(slots[sent.length - 1])];
    arrange(moves, sent.length === 1 ? `${words} is now in ${slotName(unit.rows, slots[0])}.`
      : `${sent.length} bottles of ${words} ${first === last ? `are now in ${first}.` : `have a slot now, from ${first} to ${last}.`}`);
  }
  /** Then there is nothing to choose or to search. */
  const none = rows?.length === 0 && !search && !text.trim();
  /** A field can go while the person is in it, and then the line that says why takes the focus. */
  const field = useRef<Element | null>(null);
  useEffect(() => {
    if (!field.current || field.current.isConnected) return;
    field.current = null;
    if (document.activeElement === document.body) found.current?.focus({ preventScroll: true });
  });
  const kind = search ? "matching bottle" : "bottle", amount = count(rows?.length ?? 0, kind, `${kind}s`);
  const matches = rows === null ? (refused ? "" : "Looking…")
    : old ? (refused ? "" : "Loading what is saved…")
      : none ? <>There is no bottle to put here. Add one, or record that you moved one to {place}, in {collection}.</>
        : rows.length === 0 ? `No bottle without a slot in ${place} matches that.`
          : next !== null ? `The first ${amount} without a slot in ${place}.`
            : `${amount} of ${count(wines.length, "wine", "wines")} without a slot in ${place}.`;
  /** Beside a list that is from before the check, why it can't be used stands above it. */
  const more = <MoreBottles key="more" pages={pages} count={found} list={list} />;
  const above = old && refused !== null;
  const lines = (
    <ul key="lines" ref={list} className="grid gap-md">
      {wines.map((wine) => {
        const putting = Math.min(many ?? 1, wine.rows.length);
        const words = putting === 1 ? "Put one here" : `Put ${putting} here`;
        return (
          <li key={wine.packageId} tabIndex={-1} className="focus-ring flex flex-wrap items-center justify-between gap-sm">
            <div className="min-w-0 flex-1 basis-48 text-control">
              <p className="font-medium wrap-anywhere">{wine.words}</p>
              <p className="text-ink-soft">{wine.rows.length.toLocaleString("en")}{next !== null && goesOn(wine.rows, rows ?? []) ? " or more" : ""} without a slot</p>
            </div>
            <PressButton size="sm" disabled={many === null || gone || old} aria-label={`${words}: ${wine.words}`} onClick={() => put(wine)}>{words}</PressButton>
          </li>
        );
      })}
    </ul>
  );
  return (
    <section className="grid min-w-0 gap-md wrap-anywhere" aria-labelledby={`${id}-title`}
      onFocus={({ target }) => { field.current = target.matches("input, select") ? target : null; }} onBlur={({ relatedTarget }) => { if (relatedTarget) field.current = null; }}>
      <h3 id={`${id}-title`} className="text-control font-semibold">Put a bottle here</h3>
      {!none && (kept) ? (
        <div>
          <label htmlFor={`${id}-depth`} className="text-control">Which slot</label>
          <SelectField id={`${id}-depth`} className={INPUT} value={gone ? "" : String(depth)} onChange={({ target }) => setDepth(Number(target.value))} aria-invalid={gone || undefined} aria-describedby={`${id}-gone`}>
            {gone ? <option value="" disabled>Choose a slot</option> : null}
            {deep.map(({ slot, name }) => <option key={name} value={String(slot.place)}>{name}</option>)}
          </SelectField>
          <p id={`${id}-gone`} role="status" className={gone ? WRONG : ""}>{gone ? "The slot you chose has a bottle in it now. Choose another one." : ""}</p>
        </div>
      ) : null}
      {!none && free.length > 1 ? (
        <div>
          <label htmlFor={`${id}-many`} className="text-control">How many</label>
          <input
            id={`${id}-many`} type="text" inputMode="numeric" maxLength={3} autoComplete="off" className={INPUT} value={typed} onChange={({ target }) => setTyped(target.value)}
            aria-invalid={many === null || undefined} aria-describedby={`${id}-help`}
          />
          <p id={`${id}-help`} role="status" className={many === null ? WRONG : "mt-xs text-control text-ink-soft"}>
            {many === null ? `Use a whole number from 1 to ${free.length}.` : gone ? "" : order}
          </p>
        </div>
      ) : null}
      {/* Nothing else says which one of a deep opening is left. */}
      {!none && free.length === 1 && deep.length === 1 && !gone ? <p className="text-control text-ink-soft">{order}</p> : null}
      {none ? null : (
        <div>
          <label htmlFor={`${id}-search`} className="text-control">Search the bottles without a slot in {place}</label>
          <input id={`${id}-search`} type="search" maxLength={100} autoComplete="off" className={INPUT} value={text} onChange={({ target }) => setText(target.value)} />
        </div>
      )}
      <p ref={found} tabIndex={-1} role="status" className="text-control text-ink-soft outline-none">{matches}</p>
      {above ? [more, lines] : [lines, more]}
      {none ? null : <p className="text-control text-ink-soft">A bottle that is recorded in another place shows here after you record the move in {collection}.</p>}
    </section>
  );
}
