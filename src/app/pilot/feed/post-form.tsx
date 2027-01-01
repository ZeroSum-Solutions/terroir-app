"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type SyntheticEvent } from "react";

import { feedCommandSchema, POST_TEXT_MAX, type FeedCommand } from "@/domains/pilot/feed/port";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { WineChoice, type ChosenWine } from "../inbox/wine-choice";
import { PhotoPicker } from "../media/photo-picker";
import { useLeaveGuardWithWords } from "../setup/setup-api";
import { AudienceField } from "./audience-field";
import { ChosenWines, isSameWine, type Chosen } from "./chosen-wines";
import { PAGE_AUDIENCES, tidy, UNSTORABLE } from "./feed-words";
import { STILL_HERE } from "./kept-words";
import { SendRow } from "./send-row";
import type { FeedSender } from "./use-feed-command";
import { useWriting } from "./use-writing";
import { WritingField } from "./writing-field";

const SLOT = "post";
const NO_PHOTOS: AttachedPhotos = { photos: [], shown: [] };
/** A wine without a page is added on another page, and this form isn't kept. */
const WINE_WORDS = { list: "Wines for your post", then: "Then come back here and choose it." }, LEAVING = "What you wrote here isn't kept, so share it first.";
/** The form can stand in a sheet too. React tells that one of an Escape in the sheet for the wines, which would close both. */
const ONE_SHEET = { onCancel: (event: SyntheticEvent) => event.stopPropagation() };

/** A post that is being written, and what became of it when it was sent. The part around the form keeps it, so it can outlive the form. When it `isOver`, nobody can send it any more, and only its words are worth keeping. */
export function usePostDraft(sender: FeedSender, isOver = false) {
  const [text, setText] = useState("");
  const [wines, setWines] = useState<readonly ChosenWine[]>([]);
  const [photos, setPhotos] = useState<AttachedPhotos | null>(NO_PHOTOS);
  const [audience, setAudience] = useState<Audience | null>(null);
  /** How often it was emptied. The ref knows it at once, before anything is drawn again. */
  const [round, setRound] = useState(0), rounds = useRef(0);
  const writing = useWriting(sender, SLOT);
  const isDirty = text.trim() !== "" || wines.length > 0 || photos === null || photos.photos.length > 0;
  /** Why this page can't be left now, once somebody tried. */
  const held = useLeaveGuardWithWords((isOver ? text.trim() !== "" : isDirty) || writing.isSending,
    writing.isSending ? "Your post is still being sent. Wait for the answer, then leave."
      : isOver ? STILL_HERE
        : writing.stuck ? "We don't know yet if your post is shared. Try again, or press “Change it” and empty the form, then leave."
          : "Your post isn't shared yet. Post it, or empty the form, then leave.");
  return {
    text, setText, wines, setWines, photos, setPhotos, audience, setAudience, writing, isDirty, held, round, isStill: (one: number | null) => one === rounds.current,
    clear: () => { rounds.current += 1; setRound(rounds.current); writing.change(); setText(""); setWines([]); setPhotos(NO_PHOTOS); setAudience(null); },
  };
}
export type PostDraft = ReturnType<typeof usePostDraft>;
type Problem = { field: "words" | "audience" | "photos"; text: string };

/** Words, wines and photos, or only some of them, and who can read them. */
export function PostForm({ draft, accountId, sender, asPage = null, head, page, where, onSend, onPosted }: {
  draft: PostDraft; accountId: string; sender: FeedSender;
  /** The producer's page that it is written for. Such a post can't have photos yet, and has readers of its own. */
  asPage?: string | null;
  /** Above the fields. */
  head?: ReactNode;
  /** Where to come back to after signing in, and where the post shows, in a sentence. */
  page: string; where: string;
  onSend?: () => void; onPosted: () => void;
}) {
  const id = useId(), words = useRef<HTMLTextAreaElement>(null), firstLevel = useRef<HTMLInputElement>(null);
  const { text, setText, wines, setWines, photos, setPhotos, audience, setAudience, writing, isDirty, held } = draft;
  const [chosen, setChosen] = useState<Chosen | null>(null);
  /** The sheet for the wines goes with what was typed: a wine could still be on its way in it. */
  const [choosingIn, setChoosingIn] = useState<number | null>(null), isChoosing = choosingIn === draft.round, wineOpener = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => { words.current?.focus(); }, []);
  const wrong = (field: Problem["field"]) => problem?.field === field ? problem.text : null;

  function stop(field: Problem["field"], why: string) {
    setProblem({ field, text: why });
    if (field === "audience") firstLevel.current?.focus(); else if (field === "words") words.current?.focus();
  }
  async function post(command: FeedCommand) {
    setProblem(null);
    setChosen(null);
    onSend?.();
    if (await writing.submit(command) === "ok") onPosted();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (writing.isFixed) return;
    const said = tidy(text);
    if (photos === null) return stop("photos", "Wait for your photos, or take out the ones that can't be sent.");
    if (said === "" && photos.photos.length === 0 && wines.length === 0) return stop("words", asPage === null ? "Write something, or add a wine or a photo." : "Write something, or add a wine.");
    if (audience === null) return stop("audience", "Choose who can read it.");
    const command = feedCommandSchema.safeParse({
      kind: "create_post", asPage, audience, text: said === "" ? null : said, wines: wines.map(({ wineId, editionId }) => ({ wineId, editionId })), photos: photos.photos.length === 0 ? null : photos,
    });
    if (!command.success) return stop("words", UNSTORABLE);
    void post(command.data);
  }
  function change(next: readonly ChosenWine[]) {
    setWines(next);
    setChosen(null);
    setProblem(null);
    writing.forget();
  }
  function choose(wine: ChosenWine) {
    setChoosingIn(null);
    // A wine that has to be added first comes after a wait, and what it was for may have been dropped meanwhile.
    if (!draft.isStill(choosingIn)) return;
    const isNew = !wines.some((one) => isSameWine(one, wine));
    if (isNew) change([...wines, wine]);
    setChosen({ wine, isNew });
  }
  const form = (
    <form onSubmit={submit} noValidate aria-label="Write a post" aria-busy={writing.isSending || undefined} className="grid gap-md">
      {head}
      <WritingField id={`${id}-words`} label="Your words" value={text} most={POST_TEXT_MAX} rows={4} problem={wrong("words")} readOnly={writing.isFixed} fieldRef={words}
        onChange={(value) => { setText(value); setProblem(null); writing.forget(); }} />
      <ChosenWines wines={wines} disabled={writing.isFixed} chosen={chosen} opener={wineOpener} onAdd={() => { setChosen(null); setChoosingIn(draft.round); }} onChange={change} />
      {asPage !== null ? null : <PhotoPicker accountId={accountId} opened={[]} disabled={writing.isFixed} onChange={(value) => { if (JSON.stringify(value) !== JSON.stringify(photos)) writing.forget(); setPhotos(value); setProblem((last) => last?.field === "photos" || (last && value?.photos.length) ? null : last); }} />}
      {wrong("photos") ? <p role="alert" className="text-control text-risk-ink">{wrong("photos")}</p> : null}
      <AudienceField id={`${id}-audience`} legend="Who can read it" levels={asPage === null ? AUDIENCES : PAGE_AUDIENCES} value={audience} disabled={writing.isFixed} problem={wrong("audience")} firstRef={firstLevel}
        onChange={(value) => { setAudience(value); setProblem(null); writing.forget(); }} />
      <p className="text-control text-ink-soft">{asPage === null ? "Later you can choose fewer people, but not more." : "You can't change this later. You can delete the post."}</p>
      {held}
      <SendRow writing={writing} sender={sender} page={page} name="Post" doing="Posting…" where={where} onAgain={() => { if (writing.stuck) void post(writing.stuck); }} />
    </form>
  );
  // Beside the form and not in it, because the sheet has a form of its own.
  return (
    <>
      {form}
      {isChoosing ? <div className="contents" {...ONE_SHEET}><WineChoice words={isDirty ? { ...WINE_WORDS, leaving: LEAVING } : WINE_WORDS} opener={wineOpener} onClose={() => setChoosingIn(null)} onChoose={choose} /></div> : null}
    </>
  );
}
