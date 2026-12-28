"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";
import { Photo } from "../../media/photo";
import styles from "../../service/pilot-flow.module.css";
import { CARD } from "../../setup/setup-api";
import { CellarOnly, Failed, Named } from "../cellar-only";
import { leaveWords } from "../parting-words";
import { UnitForm } from "../unit-form";
import { count, filledWords, placeWords, sizeWords, storageHref, whereWords } from "../unit-words";
import { useStorageCommand, useStorageRead, type Cellar } from "../use-storage";
import { DeleteUnit } from "./delete-unit";

const TITLE = "Storage unit";

/** One rack, fridge or bin: what it is, where it stands, its photo and how full it is, and the way to change or delete it. */
export function UnitDetail() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  return <CellarOnly title={TITLE}>{(cellar) => <Unit key={id} id={id} cellar={cellar} />}</CellarOnly>;
}

function Unit({ id, cellar }: { id: string; cellar: Cellar }) {
  const router = useRouter();
  const { value, refused, stale, reload } = useStorageRead({ view: "unit", tenantId: cellar.tenantId, id }, cellar);
  const removal = useStorageCommand(cellar);
  const [doing, setDoing] = useState<"change" | "delete" | null>(null);
  const [saved, setSaved] = useState(false);
  const [gone, setGone] = useState(false);
  /** The last picture of it, for what is said once it is gone. */
  const [seen, setSeen] = useState(value);
  if (value && value !== seen) setSeen(value);
  /** The part that was closed last, so its button takes the focus back. */
  const closed = useRef<"change" | "delete" | null>(null);
  const buttons = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (doing === null && closed.current) buttons.current?.querySelector<HTMLElement>(`[data-for="${closed.current}"]`)?.focus();
  }, [doing]);
  const page = useRef<HTMLDivElement>(null);
  /** Why nothing can be changed now. It can stand far above the buttons. */
  const showWhy = () => page.current?.querySelector<HTMLElement>('[role="alert"]')?.focus();
  // Without a word the person would take what the page shows for what is saved. After a save there is one beside the buttons.
  const unread = stale && refused !== null && !saved;
  useEffect(() => { if (unread && buttons.current?.contains(document.activeElement)) showWhy(); }, [unread]);

  /** Gone, but what the person typed stays until they stop. The server saves nothing for it any more. */
  const shown = value ?? (doing === "change" && refused?.code === "STORAGE_NOT_FOUND" ? seen : null);
  const missing = !shown && refused !== null && seen !== null;
  // What had the focus went with the unit.
  useEffect(() => { if (missing && (document.activeElement ?? document.body) === document.body) showWhy(); }, [missing]);

  const all = storageHref(cellar.tenantId);
  const back = <Link href={all} onClick={guarded(all)} className="inline-flex min-h-11 items-center text-control underline focus-ring">All storage</Link>;
  if (refused?.code === "not_ready") return <Named title={TITLE}><p className="text-control text-ink-soft">{refused.words}</p></Named>;
  function deleted() {
    setGone(true);
    if (seen) leaveWords(cellar, `${seen.unit.name} is deleted.${seen.unit.filled > 0 ? ` Its bottles stay in ${placeWords(seen.unit.place.path)}.` : ""}`);
    router.push(all);
  }
  if (!shown) {
    // It can be deleted already while the answer is still on its way.
    if (removal.busy || gone) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">{gone ? "Deleted" : "Deleting…"}</p></Named>;
    if (!refused) return <Named title={TITLE}><p role="status" className="text-control text-ink-soft">Loading…</p></Named>;
    // It can be the person's own delete that took it, and only the answer was lost. Sent again, the server says so.
    const again = async () => { if (await removal.resend()) deleted(); };
    return (
      <Named title={TITLE}>
        <div ref={page}>
          {removal.problem && removal.unsure ? <Failed words={removal.problem.words} onRetry={again} verb="Send again" /> : <Failed words={refused.words} onRetry={reload} />}
        </div>
        <p>{back}</p>
      </Named>
    );
  }
  const { unit, loose } = shown;
  const place = placeWords(unit.place.path);
  /** After a save, or an answer that refused it or never came, what is saved is something else than the page shows. */
  const close = (again: boolean, done = false) => { closed.current = doing; setDoing(null); setSaved(done); if (again) reload(); };
  /** What is saved comes first. Until it is there the buttons do nothing, and keep the focus. */
  const begin = (part: "change" | "delete") => ({
    "data-for": part, "aria-disabled": stale || undefined, className: "aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled",
  });
  function start(part: "change" | "delete") {
    if (stale) return refused ? showWhy() : undefined;
    setSaved(false);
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
        {refused ? <Failed words={refused.words} onRetry={reload} /> : null}
        <section className={`${CARD} grid gap-xs text-control`}>
          <p className="font-medium">{filledWords(unit)}</p>
          <p className="text-ink-soft">{sizeWords(unit.rows)}</p>
          <p className="text-ink-soft wrap-anywhere">
            {loose === 0 ? `No sealed bottle in ${place} is waiting for a slot.` : `${count(loose, "sealed bottle", "sealed bottles")} in ${place} ${loose === 1 ? "has" : "have"} no slot yet.`}
          </p>
        </section>
        {doing === "change" ? <UnitForm cellar={cellar} opened={unit} onSaved={() => close(true, true)} onClose={(again) => close(again)} />
          : doing === "delete" ? <DeleteUnit command={removal} unit={unit} done={gone} onDeleted={deleted} onClose={close} />
            : unit.photo ? <Photo photo={unit.photo} /> : null}
        <div className="grid gap-sm">
          {/* Always there, so that a screen reader hears the words arrive. */}
          <p role="status" className="text-control font-medium">{saved ? "Your changes are saved." : ""}</p>
          {doing === null ? (
            <div ref={buttons} className="flex flex-wrap gap-sm">
              <PressButton {...begin("change")} onClick={() => start("change")}>Change</PressButton>
              <PressButton {...begin("delete")} onClick={() => start("delete")}>Delete</PressButton>
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
