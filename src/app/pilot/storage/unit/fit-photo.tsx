"use client";

import { useDeferredValue, useEffect, useId, useReducer, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { Corners, StorageRead } from "@/domains/pilot/storage/port";
import { cn } from "@/lib/utils";
import { useSettledPress } from "../../safety/settled-press";
import { CARD, useLeaveGuardWithWords } from "../../setup/setup-api";
import { Failed, useTyping } from "../cellar-only";
import { CORNER_NAMES, firstEdge, placed, sideOfFirst, START, turned, viewOf, withCorner, type Point } from "../photo-fit";
import { asBefore } from "../row-edits";
import styles from "../storage.module.css";
import { stayWords, wayOut } from "../unit-words";
import { useStorageCommand, type Cellar } from "../use-storage";
import { photoIn, PhotoStage, Spots, type UnitPhoto } from "./photo-stage";

/** One step of a corner, half a hundredth of the photo. With Shift it is ten of them. */
const STEP = 50;
const STEPS = [["left", "←", -1, 0], ["up", "↑", 0, -1], ["down", "↓", 0, 1], ["right", "→", 1, 0]] as const;
const KEYS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowRight: [1, 0] };
const capital = (words: string) => words[0].toUpperCase() + words.slice(1);
/** In percent. A little to the left of the photo is not "-0.0". */
const percent = (share: number) => (Math.round(share / 10) / 10).toFixed(1);
const whereIs = (which: number, { x, y }: Point) => `${capital(CORNER_NAMES[which])} corner: ${percent(x)}% across and ${percent(y)}% down.`;
const folds = (which: number) => `The ${CORNER_NAMES[which]} corner can’t go there: the slots would fold over each other.`;

/**
 * Lays the slots of a unit over its photo by their four corners, for a photo that was taken at an angle too. A corner is dragged, or
 * chosen and then sent somewhere by a press on the photo, the arrow keys or the arrow buttons. `onClose` says whether something was sent.
 */
export function FitPhoto({ cellar, onSaved, onClose, ...given }: { cellar: Cellar; opened: StorageRead<"unit">; onSaved: () => void; onClose: (again: boolean) => void }) {
  /** A read that comes meanwhile can bring another version, or another photo. What the person fits is what they saw. */
  const [{ opened }] = useState(given);
  const { unit } = opened;
  const { photo } = unit;
  const [start] = useState(photo?.corners ?? START);
  const [corners, setCorners] = useState(start);
  /** The rings of a very large rack can come a moment after the finger, so that the corner never does. */
  const rings = useDeferredValue(corners);
  const [view, setView] = useState(() => viewOf(start));
  const [chosen, setChosen] = useState(0);
  /** The same words again are new ones, so that a screen reader hears them each time. */
  const [notice, setNotice] = useReducer(({ turn }: { words: string; turn: number }, words: string) => ({ words, turn: turn + 1 }), { words: "", turn: 0 });
  const [lost, setLost] = useState(false);
  const { send, resend, busy, problem, unsure } = useStorageCommand(cellar);
  const stage = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const answer = useRef<HTMLDivElement>(null);
  /** How far the corner is from the finger on it, and the corners now: the end can come before the last move is on the screen. `stuck` is while the finger is where the corner can’t go. */
  const drag = useRef<{ id: number; which: number; across: number; down: number; now: Corners; stuck: boolean } | null>(null);
  /** The press that is under way began on a corner. */
  const held = useRef(false);
  const id = useId();
  /** The corners stay as they were sent until it is known whether they are saved. */
  const off = busy || unsure;
  const isOld = problem?.code === "STORAGE_UNIT_STALE";
  /** An answer has to be seen, also when the photo is lost meanwhile. */
  const blind = !photo || (lost && !busy && !problem);
  const open = unsure || JSON.stringify(corners) !== JSON.stringify(start);
  /** "Start again" can make the picture lower, and then other buttons come under the finger. */
  const [jumps, setJumps] = useState(0);
  const settled = useSettledPress(jumps);
  const staying = useLeaveGuardWithWords(open || busy, stayWords({ busy, isOld, unsure }, blind ? "This isn’t saved yet. Try again, or cancel, before you leave." : "This isn’t saved yet. Save it, or cancel, before you leave."));
  useTyping(open && !busy, () => onClose(problem !== null));
  // Also when the photo is back after "Try again", which goes away with the press.
  useEffect(() => { if (!blind) title.current?.focus(); }, [blind]);
  useEffect(() => { if (problem) answer.current?.focus(); }, [problem]);

  if (blind) {
    return (
      <div className="grid gap-sm">
        <Failed words="This photo can’t be shown right now, so the slots can’t be fitted to it." onRetry={() => setLost(false)} onCancel={() => onClose(problem !== null)} />
        {staying}
      </div>
    );
  }

  const [wide, high] = [view.right - view.left, view.bottom - view.top];
  function pointAt({ clientX, clientY }: { clientX: number; clientY: number }): Point {
    const box = stage.current!.getBoundingClientRect();
    return { x: view.left + ((clientX - box.left) / box.width) * wide, y: view.top + ((clientY - box.top) / box.height) * high };
  }
  /** A change that is finished, unlike a drag that is still under way. */
  function change(next: Corners, words: string) {
    setCorners(next);
    setView(viewOf(next, view));
    setNotice(words);
  }
  function put(which: number, to: Point) {
    const next = withCorner(corners, which, to);
    if (next) change(next, whereIs(which, next[which]));
    else setNotice(folds(which));
  }
  const step = (which: number, [across, down]: readonly [number, number], far = false) => put(which, { x: corners[which].x + across * STEP * (far ? 10 : 1), y: corners[which].y + down * STEP * (far ? 10 : 1) });

  const handle = (which: number) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      // A button that is off still gets these.
      if (event.button !== 0 || drag.current || off) return;
      held.current = true;
      setChosen(which);
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const finger = pointAt(event);
      drag.current = { id: event.pointerId, which, across: corners[which].x - finger.x, down: corners[which].y - finger.y, now: corners, stuck: false };
    },
    onPointerMove(event: PointerEvent) {
      if (drag.current?.id !== event.pointerId || off) return;
      const { x, y } = pointAt(event);
      const { across, down } = drag.current;
      // It stays on the screen. After the drag there is more room around it, for the next one.
      const next = withCorner(corners, which, { x: Math.min(Math.max(x + across, view.left), view.right), y: Math.min(Math.max(y + down, view.top), view.bottom) });
      drag.current.stuck = next === null;
      if (!next) return;
      drag.current.now = next;
      setCorners(next);
    },
    onPointerUp: end, onPointerCancel: end, onLostPointerCapture: end,
    onClick: () => setChosen(which),
    onKeyDown(event: KeyboardEvent) {
      const by = KEYS[event.key];
      if (!by || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      setChosen(which);
      step(which, by, event.shiftKey);
    },
  });
  function end(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return;
    const { which, now, stuck } = drag.current;
    drag.current = null;
    change(now, stuck ? folds(which) : whereIs(which, now[which]));
  }
  /** A press on the photo is where the chosen corner goes. The end of a drag is no press, and one without a pointer, with a `detail` of 0, has no place. */
  function press(event: MouseEvent) {
    if (event.detail === 0 || held.current || (event.target as Element).closest("button")) return;
    put(chosen, pointAt(event));
  }

  async function save({ mediaId, description }: UnitPhoto, to: Corners | null) {
    const saved = await (unsure ? resend() : send({
      kind: "change_unit", unitId: unit.unitId, expectedVersion: unit.unitVersion, name: unit.name, look: unit.look, placeId: unit.place.placeId,
      photo: { mediaId, description, corners: to }, rows: asBefore(unit.rows), takesOut: 0,
    }));
    if (saved) onSaved();
  }
  const link = problem ? wayOut(problem.code) : null;
  const outline = corners.map(({ x, y }) => `${x / 100}% ${y / 100}%`);
  return (
    <section className={`${CARD} grid min-w-0 gap-md`} aria-labelledby={`${id}-title`} onClickCapture={settled}>
      <h2 ref={title} tabIndex={-1} id={`${id}-title`} className="font-serif text-subheading outline-none">Fit the slots to the photo</h2>
      <p id={`${id}-help`} className="text-control text-ink-soft">Bring each corner to where the openings end in the photo, so that every ring lies on its opening. Row 1 lies along the thick line. Drag a corner, or choose one and press where it goes. A corner can lie outside the photo.</p>
      {/* While it isn't known whether it was saved, only the same thing can be sent again. */}
      <fieldset disabled={off} className="grid min-w-0 gap-md">
        {/* The corners are buttons that the arrow keys move, so the press on the photo needs no key of its own. */}
        <PhotoStage ref={stage} photo={photo} view={view} onLost={() => { drag.current = null; setLost(true); }} onPointerDownCapture={() => { held.current = false; }} onClick={off ? undefined : press}>
          <div aria-hidden="true" className={styles.outside} style={{ ...photoIn(view), clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${[...outline, outline[0]].join(", ")})` }} />
          <Spots opened={opened} photo={photo} corners={rings} view={view} />
          <span aria-hidden="true" className={styles.first} style={firstEdge(corners, view, photo.height / photo.width)} />
          {CORNER_NAMES.map((name, which) => (
            <button key={name} type="button" {...handle(which)} data-corner={which} aria-pressed={which === chosen} aria-label={`${capital(name)} corner`} aria-describedby={`${id}-keys`} className={cn(styles.corner, "focus-ring")} style={placed(corners[which], view)} />
          ))}
        </PhotoStage>
        <p id={`${id}-keys`} className="sr-only">The arrow keys move it. With Shift it moves further.</p>
        <div role="group" aria-labelledby={`${id}-chosen`} className="flex flex-wrap items-center justify-between gap-sm">
          <p id={`${id}-chosen`} className="text-control font-medium">{capital(CORNER_NAMES[chosen])} corner</p>
          <div className="flex flex-wrap gap-xs">
            {STEPS.map(([way, sign, across, down]) => <PressButton key={way} size="sm" aria-label={`Move the ${CORNER_NAMES[chosen]} corner ${way}`} onClick={() => step(chosen, [across, down])}>{sign}</PressButton>)}
          </div>
        </div>
        <p role="status" className="min-h-[2lh] text-control text-ink-soft"><span key={notice.turn}>{notice.words}</span></p>
        <div className="flex flex-wrap gap-xs">
          <PressButton size="sm" onClick={() => { const next = turned(corners); change(next, `Row 1 runs along the ${sideOfFirst(next, photo.height / photo.width)} of the photo now.`); }}>Turn the slots</PressButton>
          <PressButton size="sm" onClick={() => { setView(viewOf(START)); setCorners(START); setNotice("The corners are back where they start."); setJumps(jumps + 1); }}>Start again</PressButton>
          {photo.corners ? <PressButton size="sm" onClick={() => void save(photo, null)}>Take the slots off the photo</PressButton> : null}
        </div>
      </fieldset>
      {staying}
      {problem ? (
        <div ref={answer} tabIndex={-1} role="alert" className="grid justify-items-start gap-sm rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">
          <p>{problem.words}</p>
          {link ? <a href={link.href} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center underline focus-ring">{link.label} (opens a new tab)</a> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-sm">
        <PressButton tone="primary" busy={busy} onClick={() => void save(photo, corners)}>{busy ? "Saving…" : unsure ? "Send again" : "Save"}</PressButton>
        <PressButton disabled={busy} onClick={() => onClose(problem !== null)}>{unsure || isOld ? "See what is saved" : "Cancel"}</PressButton>
      </div>
    </section>
  );
}
