"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import type { StorageUnit } from "@/domains/pilot/storage/port";
import { useSettledPress } from "../../safety/settled-press";
import styles from "../../service/pilot-flow.module.css";
import { CARD, useLeaveGuardWithWords } from "../../setup/setup-api";
import { CellarOnly, Failed, Named, OFF } from "../cellar-only";
import { leaveWords } from "../parting-words";
import { UnitForm } from "../unit-form";
import { count, filledWords, placeWords, sizeWords, storageHref, whereWords } from "../unit-words";
import { useStorageCommand, useStorageRead, type Cellar } from "../use-storage";
import { DeleteUnit } from "./delete-unit";
import { FitPhoto } from "./fit-photo";
import { PhotoWithSlots } from "./photo-stage";
import { SlotMap, type Step } from "./slot-map";

const TITLE = "Storage unit";
/** What takes the place of the slots, and has a button that opens it. */
type Part = "change" | "delete" | "fit";

/** One rack, fridge or bin: what it is, where it stands, its photo and how full it is, and the way to change or delete it. */
export function UnitDetail() {
  const params = useSearchParams();
  const [id, bottle] = [params.get("id") ?? "", params.get("bottle")];
  return <CellarOnly title={TITLE}>{(cellar) => <Unit key={`${id}/${bottle}`} id={id} wanted={bottle} cellar={cellar} />}</CellarOnly>;
}

/** `wanted` is the bottle that the person looked for. */
function Unit({ id, wanted, cellar }: { id: string; wanted: string | null; cellar: Cellar }) {
  const router = useRouter();
  const { value, refused, stale, old, reload } = useStorageRead({ view: "unit", tenantId: cellar.tenantId, id }, cellar);
  /** What is sent from the slots. */
  const command = useStorageCommand(cellar);
  const [last, setLast] = useState<Step | null>(null);
  // Here, because the slots can go off the page before the answer comes.
  // After any other refusal there is no Send again, so then nothing holds the person here. A read that is on its way, or never came, refuses nothing.
  const canResend = !refused || refused.code === "STORAGE_NOT_FOUND" || refused.code === "unknown";
  const held = useLeaveGuardWithWords(command.busy || (command.unsure && canResend), command.busy ? "Your change is still being saved. Wait for the answer before you leave."
    : "We don’t know yet if your last change was saved. Press Send again before you leave.");
  const removal = useStorageCommand(cellar);
  const [doing, setDoing] = useState<Part | null>(null);
  const [saved, setSaved] = useState(false);
  // It says so of what was sent before.
  if (saved && (command.busy || command.problem !== null)) setSaved(false);
  const [gone, setGone] = useState(false);
  /** The last picture of it, for what is said once it is gone. */
  const [seen, setSeen] = useState(value);
  if (value && value !== seen) setSeen(value);
  /** What the person read when they opened the question to delete it. The answer, and the words after it, are about this one. */
  const [doomed, setDoomed] = useState<StorageUnit | null>(null);
  const stay = useLeaveGuardWithWords(removal.busy, "This is still being deleted. Wait for the answer before you leave.");
  const [lit, setLit] = useState(wanted !== null);
  /** The part that was closed last, so its button takes the focus back. */
  const closed = useRef<Part | null>(null);
  const buttons = useRef<HTMLDivElement>(null);
  // They come under the finger that closed a part, and the second half of a double tap there would open another one.
  const settledPress = useSettledPress(doing);
  const buttonFor = (part: Part) => buttons.current?.querySelector<HTMLElement>(`[data-for="${part}"]`);
  useEffect(() => {
    if (doing === null && closed.current) (buttonFor(closed.current) ?? buttonFor("change"))?.focus();
  }, [doing]);
  const page = useRef<HTMLDivElement>(null);
  /** Why nothing can be changed now. It can stand far above the buttons. */
  const showWhy = () => page.current?.querySelector<HTMLElement>("[data-why]")?.focus();
  // Without a word the person would take what the page shows for what is saved. After a save there is one beside the buttons.
  const unread = stale && refused !== null && !saved;
  useEffect(() => { if (unread && buttons.current?.contains(document.activeElement)) showWhy(); }, [unread]);
  // Another phone can take the photo off, and the button that has the focus goes with it.
  const pictured = Boolean(value?.unit.photo);
  useEffect(() => { if (!pictured && closed.current === "fit" && document.activeElement === document.body) buttonFor("change")?.focus({ preventScroll: true }); }, [pictured]);

  /** Gone, but what the person typed stays until they stop, also while it is looked for again. The server saves nothing for it any more. */
  const shown = value ?? (doing === "change" ? seen : null);
  // Any other refusal can mean that they may not see it any more, so the form goes for good. So do the corners on the photo of a unit that is gone.
  if (!value && refused && refused.code !== "unknown" && (doing === "fit" || (doing === "change" && refused.code !== "STORAGE_NOT_FOUND"))) setDoing(null);
  /** The last change of the slots was saved. It is said when they are not there to show it, unless the person went on to something else. */
  const [settled, setSettled] = useState(false);
  const [sending, setSending] = useState(command.busy);
  if (sending !== command.busy) {
    setSending(command.busy);
    setSettled(!command.busy && command.problem === null);
  }
  // While it is being deleted there is nothing to go to yet.
  const missing = !shown && refused !== null && seen !== null && !removal.busy && !command.busy && !gone;
  // What had the focus went with the unit. What is hidden for an account check takes none, so then it waits.
  useEffect(() => { if (missing && (document.activeElement ?? document.body) === document.body) showWhy(); }, [missing, cellar.check]);

  const all = storageHref(cellar.tenantId);
  const back = <Link href={all} onClick={guarded(all)} className="inline-flex min-h-11 items-center text-control underline focus-ring">All storage</Link>;
  if (refused?.code === "not_ready") return <Named title={TITLE}><p className="text-control text-ink-soft">{refused.words}</p>{stay}<p>{back}</p></Named>;
  function deleted() {
    setGone(true);
    if (doomed) leaveWords(cellar, `${doomed.name} is deleted.${doomed.filled > 0 ? ` Its bottles stay in ${placeWords(doomed.place.path)}.` : ""}`);
    router.push(all);
  }
  if (!shown) {
    // It can be deleted already while the answer is still on its way.
    if (removal.busy || gone) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">{gone ? "Deleted" : "Deleting…"}</p>{stay}</Named>;
    if (!refused) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">Loading…</p>{held}</Named>;
    // It can be the person's own delete that took it, and only the answer was lost. Sent again, the server says so.
    const again = async () => { if (await removal.resend()) deleted(); };
    // The same goes for a change of its slots.
    const slotsAgain = async () => { await command.resend(); };
    if (command.busy) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">Saving…</p>{held}</Named>;
    return (
      <Named title={TITLE}>
        <div ref={page}>
          {removal.problem && removal.unsure ? <Failed words={removal.problem.words} onRetry={again} verb="Send again" />
            : command.unsure && canResend ? <Failed words={command.problem!.words} onRetry={slotsAgain} verb="Send again" />
              : <Failed words={`${settled ? "Your last change was saved. " : command.problem && !command.unsure ? "Your last change wasn’t saved. " : ""}${refused.words}`} onRetry={reload} />}
        </div>
        {held}
        <p>{back}</p>
      </Named>
    );
  }
  const { unit, loose } = shown;
  const place = placeWords(unit.place.path);
  /** After a save, or an answer that refused it or never came, what is saved is something else than the page shows. */
  const close = (again: boolean, done = false) => { closed.current = doing; setDoing(null); setSaved(done); if (again) reload(); };
  /** What was sent from the slots, or the newest picture of them, comes first. Meanwhile the buttons do nothing, and keep the focus. */
  const waiting = command.busy || command.problem !== null || stale;
  const begin = (part: Part) => ({
    "data-for": part, "aria-disabled": waiting || undefined, className: OFF,
  });
  function start(part: Part) {
    if (waiting) return refused || command.problem ? showWhy() : undefined;
    setSaved(false);
    setSettled(false);
    if (part === "delete" && value) setDoomed(value.unit);
    setLit(false);
    setDoing(part);
  }
  return (
    <>
      {back}
      <header className={styles.pageHead}>
        <h1 className="wrap-anywhere font-serif">{unit.name}</h1>
        <p>{whereWords(unit)}</p>
      </header>
      <div ref={page} className="grid gap-lg">
        {/* After a change it is said beside the slots, where the person is looking. */}
        {refused && (doing !== null || !stale) ? <Failed words={refused.words} onRetry={reload} /> : null}
        <section className={`${CARD} grid gap-xs text-control`}>
          <p className="font-medium">{filledWords(unit)}</p>
          <p className="text-ink-soft">{sizeWords(unit.rows)}</p>
          <p className="text-ink-soft wrap-anywhere">
            {loose === 0 ? `No sealed bottle in ${place} is waiting for a slot.` : `${count(loose, "sealed bottle", "sealed bottles")} in ${place} ${loose === 1 ? "has" : "have"} no slot yet.`}
          </p>
        </section>
        {doing === "change" ? <UnitForm cellar={cellar} opened={shown} onSaved={() => close(true, true)} onClose={(again) => close(again)} reload={reload} />
          : doing === "fit" ? <FitPhoto cellar={cellar} opened={shown} onSaved={() => close(true, true)} onClose={close} />
          : doing === "delete" ? <DeleteUnit command={removal} unit={doomed ?? unit} done={gone} onDeleted={deleted} onClose={close} /> : (
            <>
              <SlotMap cellar={cellar} opened={shown} command={command} last={last} setLast={setLast} stale={stale} old={old} refused={refused} wanted={lit ? wanted : null} onSeen={() => setLit(false)} reload={reload} />
              {unit.photo ? <PhotoWithSlots opened={shown} photo={unit.photo} lit={(lit && !stale && !old && !refused && shown.bottles.find(({ bottle }) => bottle.bottleId === wanted)) || null} /> : null}
            </>
          )}
        {stay}
        {held}
        <div className="grid gap-sm">
          {/* Always there, so that a screen reader hears the words arrive. */}
          <p role="status" className="text-control font-medium">{saved ? "Your changes are saved." : (stale || !value) && !refused ? "Loading what is saved…" : ""}</p>
          {doing === null ? (
            <div ref={buttons} className="flex flex-wrap gap-sm" onClickCapture={settledPress}>
              {unit.photo ? <PressButton {...begin("fit")} onClick={() => start("fit")}>Fit the slots to the photo</PressButton> : null}
              <PressButton {...begin("change")} onClick={() => start("change")}>Change</PressButton>
              <PressButton {...begin("delete")} onClick={() => start("delete")}>Delete</PressButton>
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
