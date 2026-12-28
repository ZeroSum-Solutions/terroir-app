"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { feedCommandSchema, POST_TEXT_MAX } from "@/domains/pilot/feed/port";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import { AUDIENCES, type Audience } from "@/domains/pilot/people/port";
import { PhotoPicker } from "../media/photo-picker";
import { useLeaveGuardWithWords } from "../setup/setup-api";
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

type ComposerProps = { kit: Kit; sender: FeedSender; onPosted: () => void };

/** The way to a new post. The form stays away until it is asked for, so that the posts come first. */
export function Composer({ kit, sender, onPosted }: ComposerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null), wasPutAway = useRef(false);
  useEffect(() => { if (!isOpen && wasPutAway.current) { wasPutAway.current = false; opener.current?.focus(); } }, [isOpen]);
  if (!isOpen) return <PressButton ref={opener} tone="primary" className="justify-self-start" onClick={() => { kit.unsay(); setIsOpen(true); }}>Write a post</PressButton>;
  return <PostForm kit={kit} sender={sender} onPosted={() => { setIsOpen(false); onPosted(); }} onPutAway={() => { wasPutAway.current = true; setIsOpen(false); }} />;
}

/** Words, photos or both, and who can read them. */
function PostForm({ kit, sender, onPosted, onPutAway }: ComposerProps & { onPutAway: () => void }) {
  const id = useId(), words = useRef<HTMLTextAreaElement>(null), firstLevel = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [audience, setAudience] = useState<Audience | null>(null);
  const [photos, setPhotos] = useState<AttachedPhotos | null>(NO_PHOTOS);
  const [problem, setProblem] = useState<Problem | null>(null);
  const writing = useWriting(sender, SLOT);
  const isDirty = text.trim() !== "" || photos === null || photos.photos.length > 0;
  useEffect(() => { words.current?.focus(); }, []);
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
    <form onSubmit={submit} noValidate aria-label="Write a post" aria-busy={writing.isSending || undefined} className="grid gap-md">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-sm">
        <h2 className="font-serif text-subheading">Write a post</h2>
        {isDirty || writing.isFixed ? null : <PressButton type="button" size="sm" onClick={onPutAway}>Not now</PressButton>}
      </div>
      <WritingField id={`${id}-words`} label="Your words" value={text} most={POST_TEXT_MAX} rows={4} problem={wrong("words")} readOnly={writing.isFixed} fieldRef={words}
        onChange={(value) => { setText(value); setProblem(null); writing.forget(); }} />
      <PhotoPicker accountId={kit.me.accountId} opened={[]} disabled={writing.isFixed} onChange={(value) => { if (JSON.stringify(value) !== JSON.stringify(photos)) writing.forget(); setPhotos(value); setProblem((last) => last?.field === "photos" || (last && value?.photos.length) ? null : last); }} />
      {wrong("photos") ? <p role="alert" className="text-control text-risk-ink">{wrong("photos")}</p> : null}
      <AudienceField id={`${id}-audience`} legend="Who can read it" levels={AUDIENCES} value={audience} disabled={writing.isFixed} problem={wrong("audience")} firstRef={firstLevel}
        onChange={(value) => { setAudience(value); setProblem(null); writing.forget(); }} />
      <p className="text-control text-ink-soft">Later you can choose fewer people, but not more.</p>
      {held}
      <SendRow writing={writing} sender={sender} page="/pilot/feed" name="Post" doing="Posting…" where="in the list below" onAgain={() => { if (writing.stuck) void post(writing.stuck); }} />
    </form>
  );
}
