"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import {
  mayAct, PRODUCER_NAME_MAX, PRODUCER_REFUSALS, PRODUCER_REGION_MAX, PRODUCER_WORDS_MAX, producerNameKey, regionSchema, type ProducerRead,
} from "@/domains/pilot/producers/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { RISK_NOTICE, TextField } from "../people/form-parts";
import { SaidLine } from "../people/use-me";
import { SheetProblem } from "../safety/safety-sheet";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { nameProblem, tidyName } from "./name-problem";
import { OwnProblem } from "./own-problem";
import { hasOtherPhotos, PagePhotos, samePhotos, type Picked } from "./page-photos";
import { MANAGE, manageHref } from "./producer-words";
import { tidyWords, type Refused } from "./producers-api";
import { useFieldProblems } from "./use-field-problems";
import { useOwnRead } from "./use-own-read";
import { useProducerCommand } from "./use-producer-command";
import { useSaid } from "./use-said";
import { WayOn } from "./way-on";
import { WhileSignedIn } from "./while-signed-in";

type Page = ProducerRead<"page">["page"];
const FIELDS = ["name", "region", "about"] as const;
type Typed = Partial<Record<(typeof FIELDS)[number], string>>;
const NOT_A_MANAGER: Refused = { ok: false, code: "PRODUCER_MANAGERS_ONLY", words: PRODUCER_REFUSALS.PRODUCER_MANAGERS_ONLY.message };

/** A manager changes the page's own words and photos. */
export function PageForm({ id }: { id: string }) {
  return (
    <WhileSignedIn typing why="Sign in to change this page.">
      {(accountId, check) => <Own id={id} accountId={accountId} check={check} />}
    </WhileSignedIn>
  );
}

function Own({ id, accountId, check }: { id: string; accountId: string; check: number }) {
  const { value, refused, refresh } = useOwnRead<"page">({ view: "page", id }, accountId, check);
  const { send, busy, problem: refusedSave, reset } = useProducerCommand(accountId);
  const { said, say, unsay } = useSaid();
  /** The page that the form stands on. Each new `start` is a form without changes. */
  const [form, setForm] = useState<{ page: Page; /** The stay on the team that it was opened in. */ placeId: string | null; start: number; /** Grows when the photos start over. */ album: number } | null>(null);
  const [typed, setTyped] = useState<Typed>({});
  const [picked, setPicked] = useState<Picked>();
  /** The form starts over with a read that comes after this one and has this version at least. */
  const [awaited, setAwaited] = useState<{ after: Page | null; least: number; words?: string } | null>(null);

  /** The form that was sent last. Its problem goes with it. */
  const [sentFrom, setSentFrom] = useState(0);
  const problem = sentFrom === form?.start ? refusedSave : null;

  const manages = mayAct(value?.me?.role ?? null, "edit");
  const newest = value && manages ? value.page : null;
  const otherPhotos = form !== null && hasOtherPhotos(picked, form.page.photos);
  const unsaved = awaited === null && (otherPhotos || FIELDS.some((field) => typed[field] !== undefined && typed[field] !== (form?.page[field] ?? "")));
  const unsure = problem?.code === "unknown";
  // Nobody loses what they typed to somebody else's save, and nobody starts to type on an old page.
  const follows = awaited ? newest !== awaited.after && (newest?.pageVersion ?? 0) >= awaited.least : !unsaved && busy === null && !unsure;
  if (newest && newest !== form?.page && (form === null || follows)) {
    const startsOver = form === null || awaited !== null;
    // A photo can go without a new version, with whoever added it. The picker stays as it is while the photos are the same.
    const isOtherAlbum = startsOver || !samePhotos(newest.photos, form.page.photos);
    setForm({
      page: newest, placeId: value?.me?.placeId ?? null, start: (form?.start ?? 0) + Number(startsOver || newest.pageVersion !== form.page.pageVersion),
      album: (form?.album ?? 0) + Number(isOtherAlbum),
    });
    setTyped({});
    if (isOtherAlbum) setPicked(undefined);
    setAwaited(null);
    if (awaited?.words) say(awaited.words);
  }
  function startOver(least: number, words?: string) {
    setAwaited({ after: newest, least, words });
    refresh();
  }

  // One of the photos went while the form was open. What is there now tells which.
  const lostPhoto = problem?.code === "MEDIA_NOT_FOUND";
  useEffect(() => { if (lostPhoto) refresh(); }, [lostPhoto, refresh]);

  const refusal = refused ?? (value && !manages ? NOT_A_MANAGER : null);
  // Nobody else can open the team page.
  const back: [string, string] = value?.me?.role ? [manageHref(id), "Your team"] : [MANAGE, "Your producers"];
  const why = refusal ? <OwnProblem refused={refusal} onRetry={refresh} back={back} /> : null;
  // Somebody who lost the page while they typed can still copy their words.
  if (form === null || (refusal && refusal.code !== "unknown" && !unsaved)) {
    return why ? <div className="grid gap-lg"><SaidLine said={said} />{why}</div> : <p role="status" className="text-control text-ink-soft">Loading…</p>;
  }
  const { page, placeId, start, album } = form;
  return (
    <div className="grid gap-lg">
      {why}
      {value?.me?.hiddenFor ? <p className={RISK_NOTICE}>A moderator hid this page. Only its team sees it until it is restored. You can still change it.</p> : null}
      <SaidLine said={said} />
      <Form
        page={page} may={manages} start={start} typed={typed} unsaved={unsaved} waiting={awaited !== null} busy={busy !== null} problem={problem} back={back}
        photos={{ accountId, album, picked, newest: lostPhoto ? newest?.photos ?? null : null }}
        onType={(field, text) => { setTyped({ ...typed, [field]: text }); unsay(); }}
        onPick={(photos) => { setPicked(photos); if (hasOtherPhotos(photos, page.photos)) unsay(); }}
        onSave={async (words) => {
          // Only a manager gets a version, and nobody else can save.
          if (placeId === null || page.pageVersion === null) return;
          setSentFrom(start);
          // Photos that nobody touched are left out, so that the save changes nothing about them.
          const result = await send({ kind: "save_page", pageId: id, placeId, expectedVersion: page.pageVersion, ...words, ...(picked && otherPhotos ? { photos: picked } : {}) });
          if (!result) return;
          say("The page is saved.");
          startOver(result.pageVersion ?? page.pageVersion + 1);
        }}
        onDrop={() => {
          reset();
          startOver(page.pageVersion ?? 0, unsure ? "This is the page as it is now. Check whether your changes are in it." : "Your changes are gone. This is the newest version of the page.");
        }}
      />
    </div>
  );
}

type Words = { name: string; region: string | null; about: string | null };

function Form({ page, may, start, typed, photos, unsaved, waiting, busy, problem, back, onType, onPick, onSave, onDrop }: {
  page: Page; /** Whether this person can still save. Who can’t may copy what they typed. */ may: boolean; start: number; typed: Typed; unsaved: boolean; /** What is there now is being read. */ waiting: boolean;
  photos: { accountId: string; album: number; picked: Picked; newest: Page["photos"] | null };
  busy: boolean; problem: Refused | null; back: [string, string]; onType: (field: keyof Typed, text: string) => void; onPick: (photos: Exclude<Picked, undefined>) => void;
  onSave: (words: Words) => void; /** Drops what was typed and starts from what is there now. */ onDrop: () => void;
}) {
  const { problems, refuse, line } = useFieldProblems(start);
  const unsure = problem?.code === "unknown";
  // While nobody knows if it was saved, the same words can go out again, and only those: others would meet the first ones.
  const locked = busy || waiting || unsure || !may;
  const held = useLeaveGuardWithWords(busy || unsaved, busy ? "The page is being saved. Wait for the answer."
    : !may && unsure ? "We don’t know if this was saved, and you can’t send it again now. Copy what you need, drop your changes, then leave."
    : !may ? "Your changes are not saved, and you can’t save them now. Copy what you need, drop your changes, then leave."
    : unsure ? "We don’t know yet if this was saved. Press “Save page” again, or drop your changes, then leave." : "Your changes are not saved yet. Save them, or drop them, then leave.");
  const now = (field: keyof Typed) => typed[field] ?? page[field] ?? "";
  const field = (name: keyof Typed) => ({ id: "page", name, problems, value: now(name), readOnly: locked, autoComplete: "off", autoCapitalize: "words" });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || waiting || !may) return;
    const name = tidyName(now("name"));
    const wrong = producerNameKey(name) === producerNameKey(page.name) ? nameProblem(name) : `Keep the name “${page.name}”. You can change its capitals, accents and signs, but not its words.`;
    const region = tidyWords(now("region"))?.replace(/\s+/g, " ") ?? null;
    const unfit = region === null || regionSchema.safeParse(region).success ? null : "That region can’t be used. It has a sign in it that may not show. Type it again instead of pasting it.";
    if (refuse(event.currentTarget, { name: wrong, region: unfit, photos: photos.picked === null ? "A photo isn’t ready yet. Wait for it, or remove it." : null })) return;
    onSave({ name, region, about: tidyWords(now("about")) });
  }

  return (
    <form noValidate onSubmit={submit} className="grid gap-md">
      <TextField {...field("name")} onChange={(event) => onType("name", event.target.value)} label="Name" maxLength={PRODUCER_NAME_MAX} />
      <TextField {...field("region")} onChange={(event) => onType("region", event.target.value)} label="Region (optional)" hint="Priorat, for example." maxLength={PRODUCER_REGION_MAX} />
      <div>
        <label htmlFor="page-about" className="text-control">About (optional)</label>
        <textarea id="page-about" name="about" rows={8} value={now("about")} onChange={(event) => onType("about", event.target.value)} maxLength={PRODUCER_WORDS_MAX} readOnly={locked} className={`${INPUT} py-sm`} />
      </div>
      <PagePhotos key={photos.album} {...photos} opened={page.photos} problem={problems.photos} disabled={locked} onChange={onPick} />
      {problem ? (
        <div className="grid justify-items-start gap-sm">
          <SheetProblem>{problem.code === "MEDIA_NOT_FOUND" ? "One of the photos can’t be used any more, so nothing was saved." : problem.words}</SheetProblem>
          {unsure ? <p className="text-control text-ink-soft">Until that is clear, you can’t change anything here.</p> : <WayOn code={problem.code} />}
        </div>
      ) : null}
      {line}
      {held}
      {(problem || held || !may) && !busy ? <div><PressButton disabled={waiting} onClick={onDrop}>{may ? "Drop my changes and show the newest" : "Drop my changes"}</PressButton></div> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton type="submit" tone="primary" size="lg" busy={busy || waiting} disabled={!may}>{busy ? "Saving…" : "Save page"}</PressButton>
        <Link href={back[0]} onClick={guarded(back[0])} className={SECONDARY_LINK}>{back[1]}</Link>
      </div>
    </form>
  );
}
