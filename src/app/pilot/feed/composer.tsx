"use client";

import { useId, useRef, useState, type FormEvent } from "react";

import { feedCommandSchema, POST_TEXT_MAX } from "@/domains/pilot/feed/port";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { PhotoPicker } from "../media/photo-picker";
import { CARD, useLeaveGuardWithWords } from "../setup/setup-api";
import { AudienceField } from "./audience-field";
import type { Kit } from "./feed-frame";
import { tidy, UNSTORABLE } from "./feed-words";
import { SendRow } from "./send-row";
import type { FeedSender } from "./use-feed-command";
import { useWriting } from "./use-writing";
import { WritingField } from "./writing-field";

const SLOT = "post";
const NO_PHOTOS: AttachedPhotos = { photos: [], shown: [] };
type Problem = { field: "words" | "audience" | "photos"; text: string };

/** Writes a new post: words, photos or both, and who can read it. */
export function Composer({ kit, sender, onPosted }: { kit: Kit; sender: FeedSender; onPosted: () => void }) {
  const id = useId(), words = useRef<HTMLTextAreaElement>(null), firstLevel = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [audience, setAudience] = useState<Audience | null>(null);
  const [photos, setPhotos] = useState<AttachedPhotos | null>(NO_PHOTOS);
  /** A new number gives an empty picker, after its photos went with a post. */
  const [round, setRound] = useState(0);
  const [problem, setProblem] = useState<Problem | null>(null);
  const writing = useWriting(sender, SLOT);
  const isDirty = text.trim() !== "" || photos === null || photos.photos.length > 0;
  const held = useLeaveGuardWithWords(isDirty || writing.isSending,
    writing.isSending ? "Your post is still being sent. Wait for the answer, then leave." : "Your post isn't shared yet. Post it, or empty the form, then leave.");
  const wrong = (field: Problem["field"]) => problem?.field === field ? problem.text : null;

  function stop(field: Problem["field"], why: string) {
    setProblem({ field, text: why });
    if (field === "audience") firstLevel.current?.focus(); else if (field === "words") words.current?.focus();
  }
  async function post(command: Parameters<typeof writing.submit>[0]) {
    setProblem(null);
    kit.unsay();
    if (await writing.submit(command) !== "ok") return;
    setText(""); setAudience(null); setPhotos(NO_PHOTOS); setRound((value) => value + 1);
    kit.done("Your post is shared.", { takesFocus: true });
    onPosted();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (writing.isFixed) return;
    const said = tidy(text);
    if (photos === null) return stop("photos", "Wait for your photos, or take out the ones that can't be sent.");
    if (said === "" && photos.photos.length === 0) return stop("words", "Write something, or add a photo.");
    if (audience === null) return stop("audience", "Choose who can read it.");
    const command = feedCommandSchema.safeParse({
      kind: "create_post", asPage: null, audience, text: said === "" ? null : said, wines: [], photos: photos.photos.length === 0 ? null : photos,
    });
    if (!command.success) return stop("words", UNSTORABLE);
    void post(command.data);
  }
  return (
    <form onSubmit={submit} noValidate aria-label="Write a post" aria-busy={writing.isSending || undefined} className={`${CARD} grid gap-md`}>
      <h2 className="font-serif text-subheading">Write a post</h2>
      <WritingField id={`${id}-words`} label="Your words" value={text} most={POST_TEXT_MAX} rows={4} problem={wrong("words")} readOnly={writing.isFixed} fieldRef={words}
        onChange={(value) => { setText(value); setProblem(null); writing.forget(); }} />
      <PhotoPicker key={round} accountId={kit.me.accountId} opened={[]} disabled={writing.isFixed} onChange={(value) => { setPhotos(value); setProblem((last) => last?.field === "photos" || (last && value?.photos.length) ? null : last); }} />
      {wrong("photos") ? <p role="alert" className="text-control text-risk-ink">{wrong("photos")}</p> : null}
      <AudienceField id={`${id}-audience`} legend="Who can read it" levels={AUDIENCES} value={audience} disabled={writing.isFixed} problem={wrong("audience")} firstRef={firstLevel}
        onChange={(value) => { setAudience(value); setProblem(null); writing.forget(); }} />
      <p className="text-control text-ink-soft">Later you can choose fewer people, but not more.</p>
      {held}
      <SendRow writing={writing} sender={sender} page="/pilot/feed" name="Post" doing="Posting…" where="in the list below" onAgain={() => { if (writing.stuck) void post(writing.stuck); }} />
    </form>
  );
}
