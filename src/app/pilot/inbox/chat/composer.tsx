"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { MESSAGE_MAX, MESSAGE_PHOTOS_MAX } from "@/domains/pilot/inbox/port";
import type { AttachedPhotos } from "@/domains/pilot/media/port";

import { PhotoPicker } from "../../media/photo-picker";
import { tidyNote } from "../../safety/safety-api";
import { useSettledPress } from "../../safety/settled-press";
import inbox from "../inbox.module.css";
import { WineChoice } from "../wine-choice";
import styles from "./chat.module.css";
import type { ChosenWine, SendCommand } from "./outbox";

/** The second half of a double tap comes within this. */
const DOUBLE_TAP_MS = 400;
const WINE_WORDS = { list: "Wines that can go into a message", then: "Then you can choose it in your message." };
const PHOTOS_GO = "What you wrote stays here. Your photos don’t, so add them again when you come back.";

export type ComposerProps = {
  /** A first message to somebody who has to say yes goes without photos, and so does all that a producer's page has not answered yet. */ mode: "at_once" | "as_request" | "to_page";
  /** The name of the producer's page that the reader answers for. */ as?: string;
  name: string; accountId: string; to: SendCommand["to"];
  draft: string; write: (draft: string) => void; wine: ChosenWine | null; choose: (wine: ChosenWine | null) => void; post: (command: SendCommand) => void;
};

/** Where a message is written. What is typed stays until it is sent, also through a reload. */
export function Composer({ mode, as, name, accountId, to, draft, write, wine, choose, post }: ComposerProps) {
  const [open, setOpen] = useState(false);
  /** Null while a photo is not ready. A new picker for each message. */
  const [photos, setPhotos] = useState<AttachedPhotos["photos"] | null>([]);
  const [round, setRound] = useState(0);
  const [isChoosing, setIsChoosing] = useState(false);
  // What is below a wine moves when it is taken out, and the button that sends the message can come under the finger.
  const settledPress = useSettledPress(`${wine?.wineId} ${wine?.editionId}`);
  /** Why it didn't go. Other words, another wine or other photos may not have that problem. */
  const [failed, setFailed] = useState<{ words: string; draft: string; wine: ChosenWine | null } | null>(null);
  const problem = failed?.draft === draft && failed.wine === wine ? failed.words : null;
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const postedAt = useRef(-DOUBLE_TAP_MS);
  const id = useId();
  const withPhotos = open && mode === "at_once";
  // With the photos it stands at the end of the chat, which may be far below.
  useLayoutEffect(() => {
    if (!withPhotos) return;
    form.current?.scrollIntoView({ block: "end" });
    // It opens above the button that was pressed.
    picker.current?.focus({ preventScroll: true });
  }, [withPhotos]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const attached = withPhotos ? photos : [];
    const words = tidyNote(draft);
    // The rest of the press that has just sent it.
    if (words === null && wine === null && attached?.length === 0 && performance.now() - postedAt.current < DOUBLE_TAP_MS) return field.current?.focus();
    const over = (words?.length ?? 0) - MESSAGE_MAX;
    const missing = attached === null ? "A photo isn’t ready. Wait for it, try it again or remove it."
      : over > 0 ? `This is too long for one message. Take out ${over} ${over === 1 ? "character" : "characters"}.`
        : words === null && wine === null && attached.length === 0 ? "Write something first." : null;
    setFailed(missing === null ? null : { words: missing, draft, wine });
    if (missing !== null || attached === null) return field.current?.focus();
    post({ kind: "send", to, text: words, wine: wine && { wineId: wine.wineId, editionId: wine.editionId }, photos: attached });
    postedAt.current = performance.now();
    setOpen(false);
    setPhotos([]);
    setRound(round + 1);
    field.current?.focus();
  }
  function takeOut() {
    choose(null);
    setFailed(null);
    field.current?.focus();
  }
  /** Enter makes a new line, as on a phone. With Ctrl or Cmd it sends. */
  function keys(event: KeyboardEvent) {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
    // Held down, it is still one press.
    if (event.repeat) event.preventDefault();
    else submit(event);
  }

  /** What goes for everything that is written here. The field names it, for somebody who comes to it without reading what is above. */
  const about = mode === "as_request" ? "This goes as a request: one message, without photos. You can write more once they say yes."
    : mode === "to_page" ? "Everybody who runs this page can read this and answer. You can send photos once they have answered." : as !== undefined ? <>You answer as <bdi>{as}</bdi>.</> : null;
  return (
    <div onClickCapture={settledPress}>
      <form ref={form} noValidate aria-label={`Write to ${name}`} className={styles.composer} data-tall={withPhotos || undefined} onSubmit={submit}>
        {about ? <p id={`${id}-about`} className={`${as === undefined ? "" : styles.as} text-control text-ink-soft`}>{about}</p> : null}
        {withPhotos ? (
          <div ref={picker} role="group" tabIndex={-1} aria-label="Photos for this message" className="focus-ring">
            <PhotoPicker key={round} accountId={accountId} opened={[]} most={MESSAGE_PHOTOS_MAX} onChange={(next) => { setPhotos(next?.photos ?? null); setFailed(null); }} />
          </div>
        ) : null}
        <label className={styles.field}>
          <span className="sr-only">Your message to {name}</span>
          <textarea ref={field} dir="auto" value={draft} rows={1} placeholder="Write a message" className="focus-ring" onKeyDown={keys}
            aria-invalid={problem !== null || undefined} aria-describedby={[about && `${id}-about`, problem !== null && `${id}-problem`].filter(Boolean).join(" ") || undefined}
            onChange={(event) => { write(event.target.value); setFailed(null); }} />
        </label>
        {problem !== null ? <p id={`${id}-problem`} role="alert" className={`${inbox.problem} text-control`}>{problem}</p> : null}
        {draft.length > MESSAGE_MAX - 200 ? <p className="text-control text-ink-soft">{draft.length} of {MESSAGE_MAX} characters</p> : null}
        {wine ? (
          <div className={styles.chosen}>
            <p className={styles.wine}>{wine.words}</p>
            <PressButton size="sm" onClick={takeOut}>Take out the wine</PressButton>
          </div>
        ) : null}
        <p role="status" className="sr-only">{wine ? `${wine.words} goes with this message.` : ""}</p>
        <div className={styles.send}>
          <div className={styles.actions}>
            <PressButton ref={opener} aria-haspopup="dialog" onClick={() => setIsChoosing(true)}>Wine</PressButton>
            {/* It comes with an answer to a request or from a page, so it stands last and moves nothing. */}
            {mode === "at_once" ? <PressButton onClick={() => { setOpen(!open); setPhotos([]); setRound(round + 1); setFailed(null); }}>{!open ? "Photos" : photos?.length === 0 ? "Close photos" : "Take out the photos"}</PressButton> : null}
          </div>
          <PressButton type="submit" tone="primary">Send</PressButton>
        </div>
      </form>
      {isChoosing ? <WineChoice words={withPhotos && photos?.length !== 0 ? { ...WINE_WORDS, leaving: PHOTOS_GO } : WINE_WORDS} opener={opener} onClose={() => setIsChoosing(false)} onChoose={(next) => { choose(next); setIsChoosing(false); }} /> : null}
    </div>
  );
}
