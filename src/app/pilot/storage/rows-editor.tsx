"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { slotCount, STORAGE_COLUMNS_MAX, STORAGE_PILE_MAX, STORAGE_ROWS_MAX, type Address, type NewRow, type Row } from "@/domains/pilot/storage/port";
import { INPUT } from "../setup/setup-api";
import { addRow, outcome, removeRow, setHolds, toggleGap, widenAll, widenOne } from "./row-edits";
import { SlotGrid } from "./slot-grid";
import { markOf, openingName } from "./slots";
import { count, OPENINGS } from "./unit-words";

const DEPTHS = ["1", "2", "3", "pile"] as const;
const FEWEST = "A row needs at least one opening. Remove the row instead.";
const WIDEST = `A row can have up to ${STORAGE_COLUMNS_MAX} openings.`;

/**
 * Changes the rows of a unit on a picture of it: press an opening to remove it or put it back, or a row's number to change that row.
 * `before` and `bottles` are the unit as it is saved, so the picture shows where the bottles are and says which edit takes one out.
 */
export function RowsEditor({ rows, before, bottles, onChange, onHalf, disabled }: {
  rows: NewRow[]; before: readonly Row[]; bottles: readonly Address[]; onChange: (rows: NewRow[]) => void;
  /** Whether the size of a pile is half typed. */ onHalf: (isHalf: boolean) => void; disabled: boolean;
}) {
  const [chosen, setChosen] = useState(1);
  const [notice, setNotice] = useState("");
  const settings = useRef<HTMLFieldSetElement>(null);
  const id = useId();
  const row = Math.min(chosen, rows.length);
  const { holds, pile, from } = rows[row - 1];
  const saved = from ? before[from.row - 1] : null;
  const { inside, takesOut, slots } = outcome(before, rows, bottles);

  // The picture above the settings can grow or shrink with an edit. A person who presses + three times has to hit it three times.
  const stood = useRef<number | null>(null);
  useLayoutEffect(() => {
    const moved = stood.current === null || !settings.current ? 0 : settings.current.getBoundingClientRect().top - stood.current;
    stood.current = null;
    if (moved !== 0) window.scrollBy(0, moved);
  }, [rows]);

  /** `words` say what happened, because the grid can be out of view. An edit that changes nothing says why. */
  function edit(next: NewRow[], words: string, refused = "") {
    if (JSON.stringify(next) === JSON.stringify(rows)) {
      stood.current = null;
      return setNotice(refused);
    }
    setNotice(words);
    onChange(next);
  }
  /** An edit with a button or a field under the picture, which stays where it is on the screen. */
  function editBelow(...given: Parameters<typeof edit>) {
    stood.current = settings.current?.getBoundingClientRect().top ?? null;
    edit(...given);
  }
  /** A pile whose size is half typed keeps its row chosen, because what is typed goes with the field. */
  function unfinished() {
    const field = settings.current?.querySelector<HTMLElement>("[data-unfinished]");
    if (!field) return false;
    setNotice(`Finish the pile of row ${row} first.`);
    field.focus();
    return true;
  }
  function choose(to: number) {
    if (to !== row && unfinished()) return;
    // Drawn before the focus moves, so the settings already name their row.
    flushSync(() => {
      setChosen(to);
      setNotice(`Row ${to} is chosen. Its settings are under the picture.`);
    });
    // The picture can be taller than the screen, so the focus goes along.
    settings.current?.focus({ preventScroll: true });
    settings.current?.scrollIntoView({ block: "nearest" });
  }
  function add(where: "above" | "below") {
    if (unfinished()) return;
    const next = addRow(rows, row, where);
    editBelow(next, where === "above" ? `A new row is above. The old row ${row} is row ${row + 1} now, of ${next.length}.` : `A new row is below. It is row ${row + 1} of ${next.length}.`, `There can be up to ${STORAGE_ROWS_MAX} rows.`);
    // The new row is the chosen one, also when the row that was chosen before is gone.
    if (next !== rows) setChosen(where === "below" ? row + 1 : row);
  }
  function step(end: "left" | "right", by: 1 | -1) {
    const next = widenOne(rows, row, end, by);
    const [last, now] = [openings(rows[row - 1]), next[row - 1]];
    const words = openings(now) === last ? `The empty place on the ${end} of row ${row} is gone. It is ${across(now)}.`
      : `Row ${row} has ${openings(now)} now. ${by > 0 ? "The new one is" : "One is gone"} on the ${end}.`;
    editBelow(next, words, by > 0 ? WIDEST : FEWEST);
  }
  function stepAll(end: "left" | "right", by: 1 | -1) {
    const next = widenAll(rows, end, by);
    // What goes at the end of a row can be an opening or an empty place.
    editBelow(next, `Every row ${by > 0 ? "has one opening more" : "is one place shorter"} on the ${end}. Row 1 is ${across(next[0])}.`, by > 0 ? WIDEST : FEWEST);
  }

  function hold(most: number, inPile: boolean) {
    const next = setHolds(rows, row, most, inPile);
    editBelow(next, `Row ${row} holds ${inPile ? "up to " : ""}${count(most, "bottle", "bottles")} in each opening. That makes ${count(slotCount(next), "slot", "slots")}.`);
  }

  return (
    <section className="grid min-w-0 gap-md" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="font-serif text-subheading">Rows and openings</h3>
      <p className="text-control text-ink-soft">Press an opening to remove it, or to put it back. Press a row’s number to change that row under the picture.</p>
      <SlotGrid
        label="Rows and openings" rows={rows} gaps disabled={disabled} rowPress={{ selected: row, onSelect: choose }}
        show={(at) => {
          const [bottlesIn, here, name] = [inside(at.row, at.column), rows[at.row - 1], openingName(at)];
          if (here.missing.includes(at.column)) return { words: `${name}: no opening. Put it back`, look: "none" };
          const [text, room] = [markOf(here, bottlesIn), here.holds === 1 ? "" : ` for ${here.holds}`];
          if (bottlesIn === 0) return { words: `${name}: an opening${room}. Remove it`, text, look: "empty" };
          return { words: `${name}: an opening${room} with ${count(bottlesIn, "bottle", "bottles")}. Remove it`, text, look: bottlesIn < here.holds ? "part" : "full" };
        }}
        onPress={(at) => edit(toggleGap(rows, at.row, at.column), `${openingName(at)} ${rows[at.row - 1].missing.includes(at.column) ? "is an opening again" : "has no opening now"}.`, FEWEST)}
      />
      <div className="grid gap-2xs text-control">
        <p role="status" className="min-h-6">{notice}</p>
        <p className="text-ink-soft">{count(rows.length, "row", "rows")} with {count(slots, "slot", "slots")} now.{takesOut > 0 ? ` ${count(takesOut, "bottle loses its slot", "bottles lose their slots")}.` : ""}</p>
      </div>
      <fieldset ref={settings} tabIndex={-1} disabled={disabled} className="focus-ring grid min-w-0 gap-sm rounded-md bg-surface-raised p-md">
        <legend className="float-left w-full text-control font-semibold">Row {row}: {openings(rows[row - 1])}</legend>
        <Ends name={`of row ${row}`} onStep={step} />
        <div>
          <label htmlFor={`${id}-holds`} className="text-control">In each opening of row {row}</label>
          <SelectField id={`${id}-holds`} className={INPUT} value={pile ? "pile" : String(holds)} onChange={({ target }) => (target.value === "pile" ? hold(saved?.pile ? saved.holds : 12, true) : hold(Number(target.value), false))}>
            {DEPTHS.map((key) => <option key={key} value={key}>{OPENINGS[key]}</option>)}
          </SelectField>
        </div>
        {pile ? <PileSize key={`${row}-${rows.length}`} id={`${id}-pile`} holds={holds} onChange={(most) => hold(most, true)} onHalf={onHalf} /> : null}
        <div className="flex flex-wrap gap-xs">
          <PressButton size="sm" onClick={() => add("above")}>Add a row above</PressButton>
          <PressButton size="sm" onClick={() => add("below")}>Add a row below</PressButton>
          <PressButton size="sm" onClick={() => editBelow(removeRow(rows, row), `Row ${row} is gone. ${count(rows.length - 1, "row", "rows")} left.`, "At least one row has to stay.")}>Remove row {row}</PressButton>
        </div>
      </fieldset>
      <fieldset disabled={disabled} className="grid min-w-0 gap-sm">
        <legend className="mb-xs text-control font-semibold">Every row at once</legend>
        <Ends name="of every row" onStep={stepAll} />
      </fieldset>
    </section>
  );
}
const openings = ({ columns, missing }: NewRow) => count(columns - missing.length, "opening", "openings");
const across = (row: NewRow) => `${row.columns} across now, with ${openings(row)}`;

/** One more or one fewer at each end. */
function Ends({ name, onStep }: { name: string; onStep: (end: "left" | "right", by: 1 | -1) => void }) {
  return (
    <div className="flex flex-wrap gap-x-sm gap-y-md sm:gap-x-2xl">
      {(["left", "right"] as const).map((end) => (
        <div key={end} role="group" aria-label={`The ${end} end ${name}`} className="grid gap-xs">
          <span aria-hidden="true" className="text-control">{end === "left" ? "Left end" : "Right end"}</span>
          <div className="flex gap-xs">
            <PressButton size="sm" aria-label={`Take one opening off the ${end} ${name}`} onClick={() => onStep(end, -1)}>−</PressButton>
            <PressButton size="sm" aria-label={`Add one opening on the ${end} ${name}`} onClick={() => onStep(end, 1)}>+</PressButton>
          </div>
        </div>
      ))}
    </div>
  );
}

const pileSize = (typed: string) => (/^\d{1,3}$/.test(typed.trim()) && Number(typed) >= 2 && Number(typed) <= STORAGE_PILE_MAX ? Number(typed) : null);
/** Keeps what is typed. Until it is a number that a pile can have, the pile is as it was, and `data-unfinished` stops the form. */
function PileSize({ id, holds, onChange, onHalf }: { id: string; holds: number; onChange: (holds: number) => void; onHalf: (isHalf: boolean) => void }) {
  const [start] = useState(holds);
  const [typed, setTyped] = useState(String(holds));
  const wrong = pileSize(typed) === null;
  useEffect(() => { onHalf(wrong); return () => onHalf(false); }, [onHalf, wrong]);
  function type(text: string) {
    setTyped(text);
    const most = pileSize(text) ?? start;
    if (most !== holds) onChange(most);
  }
  return (
    <div>
      <label htmlFor={id} className="text-control">Most bottles in one pile</label>
      <input
        id={id} type="text" inputMode="numeric" maxLength={3} autoComplete="off" className={INPUT} value={typed} onChange={({ target }) => type(target.value)}
        aria-invalid={wrong || undefined} aria-describedby={wrong ? `${id}-problem` : undefined} data-unfinished={wrong || undefined}
      />
      {wrong ? <p id={`${id}-problem`} className="mt-xs rounded-md bg-risk-wash p-sm text-control text-risk-ink">Use a whole number from 2 to {STORAGE_PILE_MAX}. Until then it stays {holds}.</p> : null}
    </div>
  );
}
