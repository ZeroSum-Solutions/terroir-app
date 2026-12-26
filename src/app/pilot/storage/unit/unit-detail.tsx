"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import styles from "../../service/pilot-flow.module.css";
import { CARD } from "../../setup/setup-api";
import { CellarOnly, Failed, Named } from "../cellar-only";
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
  const { value, refused, stale, reload } = useStorageRead({ view: "unit", tenantId: cellar.tenantId, id }, cellar);
  /** What is sent from the slots. */
  const command = useStorageCommand(cellar);
  const [last, setLast] = useState<Step | null>(null);
  const removal = useStorageCommand(cellar);
  const [doing, setDoing] = useState<Part | null>(null);
  const [saved, setSaved] = useState(false);
  // It says so of what was sent before.
  if (saved && (command.busy || command.problem !== null)) setSaved(false);
  const [gone, setGone] = useState(false);
  /** The last picture of it, for what is said once it is gone. */
  const [seen, setSeen] = useState(value);
  if (value && value !== seen) setSeen(value);
  const [lit, setLit] = useState(wanted !== null);
  /** The part that was closed last, so its button takes the focus back. */
  const closed = useRef<Part | null>(null);
  const buttons = useRef<HTMLDivElement>(null);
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

  const all = storageHref(cellar.tenantId);
  const back = <Link href={all} onClick={guarded(all)} className="inline-flex min-h-11 items-center text-control underline focus-ring">All storage</Link>;
  if (refused?.code === "not_ready") return <Named title={TITLE}><p className="text-control text-ink-soft">{refused.words}</p></Named>;
  function deleted() {
    setGone(true);
    if (seen) leaveWords(cellar, `${seen.unit.name} is deleted.${seen.unit.filled > 0 ? ` Its bottles stay in ${placeWords(seen.unit.place.path)}.` : ""}`);
    router.push(all);
  }
  if (!value) {
    // It can be deleted already while the answer is still on its way.
    if (removal.busy || gone) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">{gone ? "Deleted" : "Deleting…"}</p></Named>;
    if (!refused) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">Loading…</p></Named>;
    // It can be the person's own delete that took it, and only the answer was lost. Sent again, the server says so.
    const again = async () => { if (await removal.resend()) deleted(); };
    return (
      <Named title={TITLE}>
        {removal.problem && removal.unsure ? <Failed words={removal.problem.words} onRetry={again} verb="Send again" /> : <Failed words={refused.words} onRetry={reload} />}
        <p>{back}</p>
      </Named>
    );
  }
  const { unit, loose } = value;
  const place = placeWords(unit.place.path);
  /** After a save, or an answer that refused it or never came, what is saved is something else than the page shows. */
  const close = (again: boolean, done = false) => { closed.current = doing; setDoing(null); setSaved(done); if (again) reload(); };
  /** What was sent from the slots, or the newest picture of them, comes first. Meanwhile the buttons do nothing, and keep the focus. */
  const waiting = command.busy || command.problem !== null || stale;
  const begin = (part: Part) => ({
    "data-for": part, "aria-disabled": waiting || undefined, className: "aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled",
  });
  function start(part: Part) {
    if (waiting) return refused || command.problem ? showWhy() : undefined;
    setSaved(false);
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
        {doing === "change" ? <UnitForm cellar={cellar} opened={value} onSaved={() => close(true, true)} onClose={close} reload={reload} />
          : doing === "fit" ? <FitPhoto cellar={cellar} opened={value} onSaved={() => close(true, true)} onClose={close} />
          : doing === "delete" ? <DeleteUnit command={removal} unit={unit} done={gone} onDeleted={deleted} onClose={close} /> : (
            <>
              <SlotMap cellar={cellar} opened={value} command={command} last={last} setLast={setLast} stale={stale} refused={refused} wanted={lit ? wanted : null} onSeen={() => setLit(false)} reload={reload} />
              {unit.photo ? <PhotoWithSlots opened={value} photo={unit.photo} lit={(lit && value.bottles.find(({ bottle }) => bottle.bottleId === wanted)) || null} /> : null}
            </>
          )}
        <div className="grid gap-sm">
          {/* Always there, so that a screen reader hears the words arrive. */}
          <p role="status" className="text-control font-medium">{saved ? "Your changes are saved." : ""}</p>
          {doing === null ? (
            <div ref={buttons} className="flex flex-wrap gap-sm">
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
