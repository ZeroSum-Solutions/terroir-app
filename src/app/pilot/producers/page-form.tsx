"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import {
  mayAct, PRODUCER_NAME_MAX, PRODUCER_REFUSALS, PRODUCER_REGION_MAX, PRODUCER_WORDS_MAX, producerNameKey, type ProducerRead,
} from "@/domains/pilot/producers/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { PhotoPicker } from "../media/photo-picker";
import { RISK_NOTICE, TextField } from "../people/form-parts";
import { SaidLine } from "../people/use-me";
import { SheetProblem } from "../safety/safety-sheet";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { nameProblem, tidyName } from "./name-problem";
import { OwnProblem } from "./own-problem";
import { manageHref } from "./producer-words";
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
    <WhileSignedIn why="Sign in to change this page.">
      {(accountId, check) => <Own id={id} accountId={accountId} check={check} />}
    </WhileSignedIn>
  );
}

function Own({ id, accountId, check }: { id: string; accountId: string; check: number }) {
  const { value, refused, refresh } = useOwnRead<"page">({ view: "page", id }, accountId, check);
  const { send, busy, problem: refusedSave, reset } = useProducerCommand(accountId);
  const { said, say, unsay } = useSaid();
  /** The page that the form stands on. Each new `start` is a form without changes. */
  const [form, setForm] = useState<{ page: Page; start: number } | null>(null);
  const [typed, setTyped] = useState<Typed>({});
  /** Undefined until the photos are touched: then they stay as they are. */
  const [photos, setPhotos] = useState<AttachedPhotos | null | undefined>(undefined);
  /** The form starts over with a read that comes after this one and has this version at least. */
  const [awaited, setAwaited] = useState<{ after: Page | null; least: number; words?: string } | null>(null);

  /** The form that was sent last. Its problem goes with it. */
  const [sentFrom, setSentFrom] = useState(0);
  const problem = sentFrom === form?.start ? refusedSave : null;

  const manages = mayAct(value?.me?.role ?? null, "edit");
  const newest = value && manages ? value.page : null;
  const unsaved = awaited === null && (photos !== undefined || FIELDS.some((field) => typed[field] !== undefined && typed[field] !== (form?.page[field] ?? "")));
  const unsure = problem?.code === "unknown";
  // Nobody loses what they typed to somebody else's save, and nobody starts to type on an old page.
  const follows = awaited ? newest !== awaited.after && (newest?.pageVersion ?? 0) >= awaited.least : !unsaved && busy === null && !unsure;
  if (newest && newest !== form?.page && (form === null || follows)) {
    setForm({ page: newest, start: form === null || awaited || newest.pageVersion !== form.page.pageVersion ? (form?.start ?? 0) + 1 : form.start });
    setTyped({});
    setPhotos(undefined);
    setAwaited(null);
    if (awaited?.words) say(awaited.words);
  }
  function startOver(least: number, words?: string) {
    setAwaited({ after: newest, least, words });
    refresh();
  }

  const refusal = refused ?? (value && !manages ? NOT_A_MANAGER : null);
  const back: [string, string] = [manageHref(id), "Your team"];
  const why = refusal ? <OwnProblem refused={refusal} onRetry={refresh} back={back} /> : null;
  // Somebody who lost the page while they typed can still copy their words.
  if (form === null || (refusal && refusal.code !== "unknown" && !unsaved)) {
    return why ? <div className="grid gap-lg"><SaidLine said={said} />{why}</div> : <p role="status" className="text-control text-ink-soft">Loading…</p>;
  }
  const { page, start } = form;
  return (
    <div className="grid gap-lg">
      {why}
      {value?.me?.hiddenFor ? <p className={RISK_NOTICE}>A moderator hid this page. Only its team sees it until it is restored. You can still change it.</p> : null}
      <SaidLine said={said} />
      <Form
        page={page} start={start} accountId={accountId} typed={typed} photos={photos} unsaved={unsaved} waiting={awaited !== null} busy={busy !== null} problem={problem} back={back}
        onType={(field, text) => { setTyped({ ...typed, [field]: text }); unsay(); }}
        onPhotos={(next) => { setPhotos(next); if (next !== undefined) unsay(); }}
        onSave={async (words) => {
          setSentFrom(start);
          const result = await send({ kind: "save_page", pageId: id, expectedVersion: page.pageVersion, ...words, ...(photos ? { photos } : {}) });
          if (!result) return;
          say("The page is saved.");
          startOver(result.pageVersion ?? page.pageVersion + 1);
        }}
        onDrop={() => {
          reset();
          startOver(page.pageVersion, unsure ? "This is the page as it is now. Check whether your changes are in it." : "Your changes are gone. This is the newest version of the page.");
        }}
      />
    </div>
  );
}

type Words = { name: string; region: string | null; about: string | null };

function Form({ page, start, accountId, typed, photos, unsaved, waiting, busy, problem, back, onType, onPhotos, onSave, onDrop }: {
  page: Page; start: number; accountId: string; typed: Typed; photos: AttachedPhotos | null | undefined; unsaved: boolean; /** What is there now is being read. */ waiting: boolean;
  busy: boolean; problem: Refused | null; back: [string, string]; onType: (field: keyof Typed, text: string) => void; onPhotos: (photos: AttachedPhotos | null | undefined) => void;
  onSave: (words: Words) => void; /** Drops what was typed and starts from what is there now. */ onDrop: () => void;
}) {
  const { problems, refuse, line } = useFieldProblems(start);
  const unsure = problem?.code === "unknown";
  // While nobody knows if it was saved, the same words can go out again, and only those: others would meet the first ones.
  const locked = busy || waiting || unsure;
  const held = useLeaveGuardWithWords(busy || unsaved, busy ? "The page is being saved. Wait for the answer."
    : unsure ? "We don’t know yet if this was saved. Press “Save page” again, or drop your changes, then leave." : "What you typed is not saved yet. Save it, or drop your changes, then leave.");
  const now = (field: keyof Typed) => typed[field] ?? page[field] ?? "";
  const field = (name: keyof Typed) => ({ id: "page", name, problems, value: now(name), readOnly: locked, autoComplete: "off", autoCapitalize: "words" });

  /** The picker also reports the list that it started with. */
  function photosNow(next: AttachedPhotos | null) {
    const same = next !== null && JSON.stringify(next.photos) === JSON.stringify(page.photos.map(({ mediaId, description }) => ({ mediaId, description })));
    onPhotos(same ? undefined : next);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || waiting || photos === null) return;
    const name = tidyName(now("name"));
    const wrong = producerNameKey(name) === producerNameKey(page.name) ? nameProblem(name) : `Keep the name “${page.name}”. You can change its capitals, accents and signs, but not its words.`;
    if (refuse(event.currentTarget, { name: wrong })) return;
    onSave({ name, region: tidyWords(now("region"))?.replace(/\s+/g, " ") ?? null, about: tidyWords(now("about")) });
  }

  return (
    <form noValidate onSubmit={submit} className="grid gap-md">
      <TextField {...field("name")} onChange={(event) => onType("name", event.target.value)} label="Name" maxLength={PRODUCER_NAME_MAX} />
      <TextField {...field("region")} onChange={(event) => onType("region", event.target.value)} label="Region (optional)" hint="Priorat, for example." maxLength={PRODUCER_REGION_MAX} />
      <div>
        <label htmlFor="page-about" className="text-control">About (optional)</label>
        <textarea id="page-about" name="about" rows={8} value={now("about")} onChange={(event) => onType("about", event.target.value)} maxLength={PRODUCER_WORDS_MAX} readOnly={locked} className={`${INPUT} py-sm`} />
      </div>
      <div className="grid gap-sm">
        <PhotoPicker key={start} accountId={accountId} opened={page.photos} disabled={locked} onChange={photosNow} />
        <p className="text-control text-ink-soft">Use new uploads. A photo that you used somewhere else can’t go here, or it would show who you are.</p>
      </div>
      {problem ? (
        <div className="grid justify-items-start gap-sm">
          <SheetProblem>{problem.words}</SheetProblem>
          {unsure ? <p className="text-control text-ink-soft">Until that is clear, you can’t change the words.</p> : <WayOn code={problem.code} />}
        </div>
      ) : null}
      {photos === null ? <p className="text-control text-ink-soft">You can save once the photos above are in order.</p> : null}
      {line}
      {held}
      {(problem || held) && !busy ? <div><PressButton disabled={waiting} onClick={onDrop}>Drop my changes and show the newest</PressButton></div> : null}
      <div className="flex flex-wrap gap-xs">
        <PressButton type="submit" tone="primary" size="lg" busy={busy || waiting} disabled={photos === null}>{busy ? "Saving…" : "Save page"}</PressButton>
        <Link href={back[0]} onClick={guarded(back[0])} className={SECONDARY_LINK}>{back[1]}</Link>
      </div>
    </form>
  );
}
