"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import {
  slotName, STORAGE_COLUMNS_MAX, STORAGE_LOOKS, STORAGE_NAME_MAX, STORAGE_PILE_MAX, STORAGE_ROWS_MAX, STORAGE_SLOTS_MAX, storageCommandSchema,
  STORAGE_REFUSALS, type NewRow, type StorageCommand, type StorageLook, type StorageRead,
} from "@/domains/pilot/storage/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { PhotoPicker } from "../media/photo-picker";
import { CARD, INPUT, PRIMARY_LINK, useLeaveGuard } from "../setup/setup-api";
import { Failed, useTyping } from "./cellar-only";
import { asBefore, outcome, toSend } from "./row-edits";
import { RowsEditor } from "./rows-editor";
import { collectionHref, count, losing, OPENINGS, placeWords, wayOut } from "./unit-words";
import { usePlaces, useStorageCommand, type Cellar } from "./use-storage";

const EMPTY = { name: "", look: "rack", placeId: "", rows: "", columns: "", holds: "1", pile: "" };
type Draft = typeof EMPTY;
/** Stands for a place that is not among the places any more. Another one has to be chosen, also when it comes back. */
const GONE = "gone";
type Problems = Partial<Record<keyof Draft | "photo" | "grid", string>>;
type Opened = StorageRead<"unit">;
/** Refusals that can come from bottles that were put in after the page was read. */
const BOTTLES_MOVED = ["STORAGE_COUNT_CHANGED", "STORAGE_PILE_TOO_SMALL", "STORAGE_PLACE_IN_USE"];

/** A whole number as typed, or null when it is none of these. */
const whole = (typed: string, from: number, to: number) => (/^\d{1,4}$/.test(typed.trim()) && Number(typed) >= from && Number(typed) <= to ? Number(typed) : null);
function sizeOf({ rows, columns, holds, pile }: Draft) {
  const size = { rows: whole(rows, 1, STORAGE_ROWS_MAX), columns: whole(columns, 1, STORAGE_COLUMNS_MAX), holds: holds === "pile" ? whole(pile, 2, STORAGE_PILE_MAX) : Number(holds) };
  return { ...size, slots: size.rows && size.columns && size.holds ? size.rows * size.columns * size.holds : null };
}
function sizeProblems(draft: Draft): Problems {
  const { rows, columns, holds, slots } = sizeOf(draft);
  return {
    ...(rows === null && { rows: `Use a whole number from 1 to ${STORAGE_ROWS_MAX}.` }),
    ...(columns === null && { columns: `Use a whole number from 1 to ${STORAGE_COLUMNS_MAX}.` }),
    ...(holds === null && { pile: `Use a whole number from 2 to ${STORAGE_PILE_MAX}.` }),
    ...(slots !== null && slots > STORAGE_SLOTS_MAX && { rows: tooMany(slots) }),
  };
}
const tooMany = (slots: number) => `That makes ${count(slots, "slot", "slots")}. A rack can have up to ${STORAGE_SLOTS_MAX.toLocaleString("en")} here. Use fewer rows or openings.`;
/** The bottles that these rows take out of their slots, each with the slot it is in. In another slot it is another loss. */
const losers = ({ unit, bottles }: Opened, rows: NewRow[]) => outcome(unit.rows, rows, bottles).lost.map(({ bottle, row, column, place }) => `${bottle.bottleId} ${row}/${column}/${place}`);
function gridProblems({ unit, bottles }: Opened, rows: NewRow[]): Problems {
  const { slots, tooFull, tooMany: over } = outcome(unit.rows, rows, bottles);
  if (tooFull) return { grid: `${slotName(rows, tooFull)} has more bottles in it than it would hold. Take some out first.` };
  return over ? { grid: tooMany(slots) } : {};
}

/** The command for what was typed, or what is wrong with it. A new unit has all rows the same. Single ones are changed afterwards. */
function checked(draft: Draft, photos: AttachedPhotos | null, opened: Opened | null, changed: NewRow[]): { command: StorageCommand } | { problems: Problems } {
  const problems: Problems = {
    ...(draft.name.trim() === "" && { name: "Give it a name, such as “Kitchen rack”." }),
    ...(draft.placeId === "" && { placeId: "Choose where it stands." }),
    ...(opened ? gridProblems(opened, changed) : sizeProblems(draft)),
    ...(photos === null && { photo: "The photo isn’t ready. Wait for it, or do what it says beside it." }),
  };
  if (Object.keys(problems).length > 0) return { problems };
  const unit = opened?.unit;
  const photo = photos?.photos[0];
  // The corners of the grid belong to one photo, so another one starts without them.
  const corners = photo && photo.mediaId === unit?.photo?.mediaId ? unit.photo.corners : null;
  const said = { name: draft.name, look: draft.look, placeId: draft.placeId, photo: photo ? { ...photo, corners } : null };
  const { rows, columns, holds } = sizeOf(draft);
  const command = storageCommandSchema.safeParse(unit
    ? { kind: "change_unit", unitId: unit.unitId, expectedVersion: unit.unitVersion, ...said, rows: toSend(changed), takesOut: outcome(unit.rows, changed, opened.bottles).takesOut }
    : { kind: "create_unit", ...said, rows: Array.from({ length: rows! }, () => ({ columns, holds, pile: draft.holds === "pile", missing: [], height: 10 })) });
  return command.success ? { command: command.data } : { problems: { name: "Some characters in this name can’t be saved. Type it again." } };
}

/**
 * Adds a rack, a fridge or a bin, or changes the one that `opened` holds: what it is, where it stands, its photo and its rows.
 * `onClose` comes when the person stops, with whether something was sent: then the page can show something else than what is saved,
 * and has to read it again. With a `command` nobody knows yet whether that was saved. A page that adds then keeps the form, put
 * `aside`, so it can only be sent again as it was. A change needs no such care: it is for one version, so it can't be done twice.
 * `reload` is for a change, when the bottles in the unit are not the ones that the page shows any more.
 */
export function UnitForm({ cellar, opened = null, aside = false, onSaved, onClose, reload }: {
  cellar: Cellar; opened?: Opened | null; aside?: boolean; onSaved: (unitId: string) => void; onClose: (again: boolean, command: StorageCommand | null) => void; reload?: () => void;
}) {
  /** A read that comes while the form is open can bring another version. What the person changes is the one that they saw, with the newest bottles in it. */
  const [first] = useState(opened);
  const [seen, setSeen] = useState(opened);
  const isSame = opened?.unit.unitVersion === first?.unit.unitVersion;
  if (isSame && opened !== seen) setSeen(opened);
  const unit = first?.unit;
  const [start] = useState(() => ({
    rows: unit ? asBefore(unit.rows) : [],
    draft: unit ? { ...EMPTY, name: unit.name, look: unit.look, placeId: unit.place.placeId } : EMPTY,
    photos: unit?.photo ? [{ mediaId: unit.photo.mediaId, description: unit.photo.description, width: unit.photo.width, height: unit.photo.height }] : [],
  }));
  const [draft, setDraft] = useState<Draft>(start.draft);
  const [photos, setPhotos] = useState<AttachedPhotos | null>({ photos: start.photos.map(({ mediaId, description }) => ({ mediaId, description })), shown: [] });
  const [rows, setRows] = useState(start.rows);
  /** What was wrong when the person last pressed the button. What is right by now goes, and a new mistake waits for the next press. */
  const [missed, setMissed] = useState<{ names: string[]; turn: number }>({ names: [], turn: 0 });
  /** How often a link on the page was turned away since the person last typed or sent. */
  const [held, setHeld] = useState(0);
  /** It is saved, and the next page is on its way. */
  const [done, setDone] = useState(false);
  /** The bottles that the person's own edits take out. A read in the background can add others, and those are said before anything is sent. */
  const [agreed, setAgreed] = useState<readonly string[]>([]);
  /** How often it was said that other bottles lose their slot by now. */
  const [asked, setAsked] = useState(0);
  /** The size of a pile is half typed, so the rows don't have it yet. */
  const [isHalf, setHalf] = useState(false);
  const { places: read, problem: noPlaces, reload: askAgain } = usePlaces(cellar);
  /** Once the form is here it stays, with its photo and what may be on its way, also when the places are refused later. */
  const [begun, setBegun] = useState(false);
  const places = read ?? (begun ? [] : null);
  const { send, resend, unclear, busy, problem, unsure } = useStorageCommand(cellar);
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  const loading = useRef<HTMLParagraphElement>(null);
  const id = useId();

  const off = busy || unsure || done;
  // Only what is hidden stays as it was. What was said about leaving is over.
  if (aside && held > 0) setHeld(0);
  /** With one place there is nothing to choose, so it is no typing either. */
  const only = places?.length === 1 ? places[0].placeId : "";
  // What was sent keeps its place.
  if (read && !off && draft.placeId !== "" && draft.placeId !== GONE && !read.some(({ placeId }) => placeId === draft.placeId)) setDraft((last) => ({ ...last, placeId: GONE }));
  const typed = (one: Draft, pictures: readonly { mediaId: string; description: string | null }[]) =>
    JSON.stringify([{ ...one, placeId: one.placeId === only ? "" : one.placeId }, pictures.map(({ mediaId, description }) => [mediaId, description])]);
  const dirty = photos === null || isHalf || typed(draft, photos.photos) !== typed(start.draft, start.photos) || JSON.stringify(rows) !== JSON.stringify(start.rows);
  useLeaveGuard(!aside && !done && (dirty || busy || unsure), () => { setHeld((times) => times + 1); return true; });
  useTyping(!aside && (dirty || unsure) && !busy && !done, () => onClose(problem !== null, unclear()));
  // The button that opened this is gone, and so is what stood here before. When it comes back, it says first why it is still here.
  const nowhere = places?.length === 0 && !begun;
  if (places !== null && places.length > 0 && !begun) setBegun(true);
  const step = places !== null ? (nowhere ? "no place" : "form") : noPlaces ? null : "loading";
  useEffect(() => { if (step && !aside) (answer.current ?? title.current ?? loading.current)?.focus(); }, [step, aside]);
  // The button that was pressed is off while it is sent, so the answer takes the focus. A field that is wrong takes it too.
  useEffect(() => { if (problem) answer.current?.focus(); }, [problem]);
  // Each time, because the person can have scrolled away from it since, and a press on a link doesn't always move the focus.
  useEffect(() => {
    if (held === 0) return;
    answer.current?.focus();
    answer.current?.scrollIntoView?.({ block: "nearest" });
  }, [held]);
  useEffect(() => { form.current?.querySelector<HTMLElement>("[aria-invalid], [data-problem]")?.focus(); }, [missed.turn]);
  useEffect(() => { if (asked > 0) warning.current?.focus(); }, [asked]);
  const moved = problem !== null && BOTTLES_MOVED.includes(problem.code);
  useEffect(() => { if (moved) reload?.(); }, [moved, reload]);

  if (places === null && noPlaces) return <Failed words={noPlaces.words} onRetry={askAgain} onCancel={() => onClose(problem !== null, unclear())} />;
  if (places === null) return <p ref={loading} tabIndex={-1} role="status" className="text-control text-ink-soft outline-none">Loading your places…</p>;
  if (nowhere) {
    return (
      <section className={CARD}>
        <h2 ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">Add a place first</h2>
        <p className="mt-xs text-control text-ink-soft">A rack stands in a place of your collection, such as your kitchen. You don’t have one yet.</p>
        <div className="mt-md flex flex-wrap gap-sm">
          <Link href={collectionHref(cellar.tenantId)} onClick={guarded(collectionHref(cellar.tenantId))} className={PRIMARY_LINK}>Open your collection</Link>
          <PressButton onClick={() => onClose(false, null)}>Cancel</PressButton>
        </div>
      </section>
    );
  }

  const chosen = places.find(({ placeId }) => placeId === draft.placeId);
  /** A place that is gone has to be chosen anew, unless it is in what was sent. */
  const full = { ...draft, placeId: draft.placeId === "" ? only : chosen || off ? draft.placeId : "" };
  const stands = places.find(({ placeId }) => placeId === full.placeId);
  /** Why there may be a place missing in the choice. */
  const trouble = noPlaces ? (noPlaces.code === "unknown" ? "We couldn’t look for new places. Check the connection, then try again." : noPlaces.words)
    : read?.length === 0 ? "Your collection has no place any more. Add one there, then look again." : null;
  const { slots } = sizeOf(draft);
  const lost = seen ? losers(seen, rows) : [];
  // One that stays after all is no longer agreed to: the warning went, so it is said again if that bottle comes back.
  if (agreed.some((one) => !lost.includes(one))) setAgreed(agreed.filter((one) => lost.includes(one)));
  if (lost.length === 0 && asked > 0) setAsked(0);
  const takesOut = lost.length;
  const isAgreed = lost.every((one) => agreed.includes(one));
  const result = missed.names.length > 0 ? checked(full, photos, seen, rows) : null;
  const problems: Problems = result && "problems" in result ? Object.fromEntries(Object.entries(result.problems).filter(([name]) => missed.names.includes(name))) : {};
  /** The only place stays the chosen one from the first typing on. The places can be read again, and be others then. */
  const set = (patch: Partial<Draft>) => { setDraft((last) => ({ ...last, placeId: last.placeId || only, ...patch })); setHeld(0); };
  const changePhotos = (next: AttachedPhotos | null) => {
    setPhotos(next);
    setHeld(0);
    if (next === null || next.photos.length > 0) setDraft((last) => ({ ...last, placeId: last.placeId || only }));
  };
  function changeRows(next: NewRow[]) {
    setRows(next);
    setHeld(0);
    setAsked(0);
    if (seen) setAgreed(losers(seen, next).filter((one) => agreed.includes(one) || !lost.includes(one)));
  }
  const field = (name: keyof Draft) => ({
    id: `${id}-${name}`, value: full[name], problem: problems[name], onChange: ({ target }: { target: { value: string } }) => set({ [name]: target.value }),
  });

  /** Another phone changed the unit itself, so this can't be saved any more. What was sent says so with its own answer. */
  const isOld = problem?.code === "STORAGE_UNIT_STALE" || (!isSame && !off);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setHeld(0);
    // While nobody knows whether it was saved, only exactly the same is sent, whatever the page has read since.
    if (unsure) return finish(await resend());
    if (isOld) return answer.current?.focus();
    const ready = checked(full, photos, seen, rows);
    const names = "problems" in ready ? Object.keys(ready.problems) : [];
    setMissed(({ turn }) => ({ names, turn: turn + 1 }));
    // A field can also say itself what is wrong with it.
    if (!("command" in ready) || form.current?.querySelector("[data-unfinished]")) return;
    if (!isAgreed) {
      setAgreed(lost);
      return setAsked((times) => times + 1);
    }
    setAsked(0);
    // The only place may not be the only one by the time the answer is here.
    setDraft((last) => ({ ...last, placeId: full.placeId }));
    finish(await send(ready.command));
  }
  function finish(saved: { unitId: string } | null) {
    setHeld(0);
    if (!saved) return;
    setDone(true);
    onSaved(saved.unitId);
  }
  const link = problem && !isOld ? wayOut(problem.code) : null;
  const [verb, sending] = unit ? [takesOut > 0 ? `Save and take out ${count(takesOut, "bottle", "bottles")}` : "Save", "Saving…"] : ["Add it", "Adding…"];
  /** Why a link on the page was turned away. */
  const staying = busy ? "This is still being sent. Wait for the answer before you leave."
    : isOld ? "This was changed after you opened it, so it can’t be saved. Press See what is saved before you leave."
    : problem?.code === "STORAGE_NOT_FOUND" ? "This, or the place you chose for it, is gone. Choose another place and save, or press Cancel, before you leave."
    : unsure ? "We don’t know if this was saved. Send it again, or press See what is saved, before you leave." : `This isn’t saved yet. ${unit ? "Save" : "Add"} it, or cancel, before you leave.`;

  return (
    <form ref={form} noValidate onSubmit={submit} className={`${CARD} grid gap-lg`} aria-labelledby={`${id}-title`}>
      <h2 ref={title} tabIndex={-1} id={`${id}-title`} className="wrap-anywhere font-serif text-subheading outline-none">{unit ? `Change ${unit.name}` : "Add a rack, fridge or bin"}</h2>
      {/* While it isn't known whether it was saved, only the same thing can be sent again. Anything else could add a second one. */}
      <fieldset disabled={off} className="grid min-w-0 gap-md">
        <Field label="Name" {...field("name")}>{(tied) => <input {...tied} type="text" maxLength={STORAGE_NAME_MAX} autoComplete="off" className={INPUT} />}</Field>
        <Field label="What it looks like" {...field("look")}>
          {(tied) => <SelectField {...tied} className={INPUT}>{(Object.keys(STORAGE_LOOKS) as StorageLook[]).map((look) => <option key={look} value={look}>{STORAGE_LOOKS[look]}</option>)}</SelectField>}
        </Field>
        <Field label="Where it stands" {...field("placeId")}>
          {(tied) => (
            <SelectField {...tied} className={INPUT}>
              <option value="">Choose a place</option>
              {full.placeId !== "" && !stands ? <option value={full.placeId}>The place you chose</option> : null}
              {places.map(({ placeId, path }) => <option key={placeId} value={placeId}>{placeWords(path)}</option>)}
            </SelectField>
          )}
        </Field>
        {/* A small phone cuts a choice of more than ten wide letters off, and the end is what tells two shelves apart. */}
        {stands && placeWords(stands.path).length > 10 ? <p className="wrap-anywhere text-control text-ink-soft">{placeWords(stands.path)}</p> : null}
        {/* The places from before may still be here, but one that was added since is not. Nothing can be chosen while the fields are off. */}
        {trouble && !off ? (
          <div className="grid justify-items-start gap-sm">
            <p role="alert" className="w-full rounded-md bg-risk-wash p-sm text-control text-risk-ink">{trouble}</p>
            {noPlaces ? null : <a href={collectionHref(cellar.tenantId)} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-control underline focus-ring">Open your collection (opens a new tab)</a>}
            {/* This goes while it looks, so the choice takes the focus. */}
            <PressButton onClick={() => { document.getElementById(`${id}-placeId`)?.focus(); askAgain(); }}>Look again</PressButton>
          </div>
        ) : null}
        {unit ? <RowsEditor rows={rows} before={unit.rows} bottles={seen?.bottles ?? []} onChange={changeRows} onHalf={setHalf} disabled={off} /> : (
          <>
            <div className="grid gap-md sm:grid-cols-2">
              <Field label="Rows" {...field("rows")}>{(tied) => <input {...tied} type="text" inputMode="numeric" maxLength={4} autoComplete="off" className={INPUT} />}</Field>
              <Field label="Openings in a row" {...field("columns")}>{(tied) => <input {...tied} type="text" inputMode="numeric" maxLength={4} autoComplete="off" className={INPUT} />}</Field>
            </div>
            <Field label="In each opening" {...field("holds")}>
              {(tied) => <SelectField {...tied} className={INPUT}>{(["1", "2", "3", "pile"] as const).map((key) => <option key={key} value={key}>{OPENINGS[key]}</option>)}</SelectField>}
            </Field>
            {draft.holds === "pile" ? (
              <Field label="Most bottles in one pile" {...field("pile")}>{(tied) => <input {...tied} type="text" inputMode="numeric" maxLength={4} autoComplete="off" className={INPUT} />}</Field>
            ) : null}
            <p role="status" className="text-control text-ink-soft">{slots === null ? "Count the rows and the openings as you face it." : `That makes ${count(slots, "slot", "slots")}.`}</p>
          </>
        )}
        {problems.grid ? <Wrong>{problems.grid}</Wrong> : null}
        <p className="text-control text-ink-soft">You can add a photo, but you don’t have to.</p>
        <PhotoPicker accountId={cellar.accountId} opened={start.photos} most={1} onChange={changePhotos} disabled={off} />
        {problems.photo ? <Wrong>{problems.photo}</Wrong> : null}
      </fieldset>
      {problem || isOld || held > 0 ? (
        <div ref={answer} tabIndex={-1} role="alert" className="grid justify-items-start gap-sm rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">
          <p>{held > 0 ? staying : isOld ? STORAGE_REFUSALS.STORAGE_UNIT_STALE.message : problem?.words}</p>
          {link && held === 0 ? <a href={link.href} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center underline focus-ring">{link.label} (opens a new tab)</a> : null}
        </div>
      ) : null}
      {/* Always there, so that a screen reader hears the words arrive. */}
      {unit ? (
        <p ref={warning} tabIndex={-1} role="status" className="wrap-anywhere text-control font-medium outline-none">
          {takesOut > 0 ? losing(takesOut, unit.place.path) : ""}{takesOut > 0 && asked > 0 && isAgreed && !isOld ? " That has changed since you changed the rows. Press the button again to save it like this." : ""}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-sm">
        <PressButton tone="primary" type="submit" busy={busy || done}>{done ? (unit ? "Saved" : "Added. Opening it…") : busy ? sending : unsure ? "Send again" : verb}</PressButton>
        <PressButton disabled={busy || done} onClick={() => onClose(problem !== null, unclear())}>{unsure || isOld ? "See what is saved" : "Cancel"}</PressButton>
      </div>
    </form>
  );
}

/** What is wrong with something that is not one field. It takes the focus, because the button that was pressed can be far below it. */
const Wrong = ({ children }: { children: string }) => <p role="alert" tabIndex={-1} data-problem="" className="rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">{children}</p>;

type Tied = Pick<ComponentProps<"input">, "id" | "aria-invalid" | "aria-describedby"> & { value: string; onChange: (event: { target: { value: string } }) => void };
/** A label, the control and what is wrong with it. */
function Field({ label, problem, children, ...control }: { label: string; id: string; problem: string | undefined; value: string; onChange: Tied["onChange"]; children: (tied: Tied) => ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={control.id} className="text-control">{label}</label>
      {children({ ...control, "aria-invalid": problem ? true : undefined, "aria-describedby": problem ? `${control.id}-problem` : undefined })}
      {problem ? <p id={`${control.id}-problem`} className="mt-xs rounded-md bg-risk-wash p-sm text-control text-risk-ink">{problem}</p> : null}
    </div>
  );
}
