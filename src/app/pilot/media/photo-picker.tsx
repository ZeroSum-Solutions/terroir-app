"use client";

import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import {
  MEDIA_DESCRIPTION_MAX, MEDIA_MAX_PER_ITEM, MEDIA_RIGHTS, MEDIA_UPLOAD_TYPES, photoDescriptionSchema,
  type AttachedPhotos, type ShownPhotos, type UploadRequest,
} from "@/domains/pilot/media/port";
import { cn } from "@/lib/utils";
import { fileProblem, sendPhoto, uploadRequest } from "./media-client";
import { Photo, type PhotoProps } from "./photo";

export type PhotoPickerProps = {
  /** The signed-in account the page was read for. The server stores nothing when somebody else is signed in. */
  accountId: string;
  /** The item's photos when the page opened, and none for a new item. The picker keeps the list from there. */
  opened: ShownPhotos;
  /** The most photos this item may carry, when that is fewer than the port allows. */
  most?: number;
  /** What the screen sends with the item. Null while a photo is on its way: the screen must not save then, or the item would go without it. */
  onChange: (photos: AttachedPhotos | null) => void;
  /** True while the screen is saving. */
  disabled?: boolean;
};

type Rights = UploadRequest["command"]["rights"];
/** One place in the list: a photo that is stored, or a chosen file on its way. */
type Entry = {
  key: string; text: string; fileName: string | null;
  now: { state: "stored"; photo: PhotoProps["photo"] } | { state: "sending" } | { state: "failed"; message: string; again: boolean };
};
type Job = { key: string; file: File; rights: Rights; request?: UploadRequest };

const RIGHTS_WORDS: Record<Rights, string> = { took_it: "I took them myself", has_permission: "I have permission to use them" };
const UNREADABLE = "This file can’t be read. Choose it again.";
const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const storable = (text: string) => text.trim() === "" || photoDescriptionSchema.safeParse(text).success;

/** The list for the item's command, or null while a photo is on its way, was refused or has a description that can't be stored. */
function listed(entries: readonly Entry[], opened: ShownPhotos): AttachedPhotos | null {
  const photos: AttachedPhotos["photos"] = [];
  for (const { now, text } of entries) {
    if (now.state !== "stored" || !storable(text)) return null;
    photos.push({ mediaId: now.photo.mediaId, description: text.trim() || null });
  }
  return { photos, shown: opened.map(({ mediaId }) => mediaId) };
}

/**
 * Chooses, sends, orders and describes the photos of one item. A photo is stored as soon as it is chosen, for its owner
 * alone, and belongs to the item once the lane's own command names it. One that no item uses is deleted after a day.
 * When the item is read again, give the picker a new `key`: it reads `opened` once.
 */
export function PhotoPicker({ accountId, opened, most = MEDIA_MAX_PER_ITEM, onChange, disabled = false }: PhotoPickerProps) {
  const [first] = useState(opened);
  const [entries, setEntries] = useState<Entry[]>(() => opened.map((photo) => ({
    key: photo.mediaId, text: photo.description ?? "", fileName: null, now: { state: "stored", photo },
  })));
  const [rights, setRights] = useState<Rights | null>(null);
  const [notice, setNotice] = useState("");
  const waiting = useRef<Job[]>([]);
  /** Every file that isn't stored yet, so it can be sent again. */
  const kept = useRef(new Map<string, Job>());
  const current = useRef<{ key: string; stop: AbortController } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  const value = useMemo(() => listed(entries, first), [entries, first]);
  const report = useEffectEvent(onChange);
  useEffect(() => { report(value); }, [value]);
  useEffect(() => () => { waiting.current = []; current.current?.stop.abort(); }, []);

  const limit = Math.min(most, MEDIA_MAX_PER_ITEM);
  const full = entries.length >= limit;
  const sending = entries.filter(({ now }) => now.state === "sending").length;
  const refused = entries.filter(({ now }) => now.state === "failed").length;
  const change = (key: string, patch: Partial<Entry>) =>
    setEntries((all) => all.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry)));

  /** Sends what waits, one at a time: the server prepares only a few photos at once. */
  async function run() {
    if (current.current) return;
    for (let job = waiting.current.shift(); job; job = waiting.current.shift()) {
      const { key, file } = job;
      const stop = new AbortController();
      current.current = { key, stop };
      try {
        job.request ??= await uploadRequest(accountId, file, job.rights);
      } catch {
        change(key, { now: { state: "failed", message: UNREADABLE, again: false } });
        continue;
      }
      if (stop.signal.aborted) continue; // removed while the file was read
      const outcome = await sendPhoto(job.request, file, stop);
      if (outcome.state === "stored") {
        kept.current.delete(key);
        change(key, { now: { state: "stored", photo: { ...outcome.receipt.photo, description: null } } });
      } else change(key, { now: outcome });
    }
    current.current = null;
  }

  function choose(files: File[]) {
    if (!rights || files.length === 0) return;
    const room = Math.max(0, limit - entries.length);
    const added = files.slice(0, room).map((file): Entry => {
      const key = crypto.randomUUID();
      const problem = fileProblem(file);
      if (problem) return { key, text: "", fileName: file.name, now: { state: "failed", message: problem, again: false } };
      const job = { key, file, rights };
      kept.current.set(key, job);
      waiting.current.push(job);
      return { key, text: "", fileName: file.name, now: { state: "sending" } };
    });
    setEntries((all) => [...all, ...added]);
    setNotice(files.length > room ? `Up to ${count(limit, "photo fits", "photos fit")} here, so ${count(files.length - room, "was", "were")} left out.` : "");
    void run();
  }

  function sendAgain(key: string) {
    const job = kept.current.get(key);
    if (!job) return;
    change(key, { now: { state: "sending" } });
    waiting.current.push(job);
    void run();
  }

  function remove(key: string) {
    kept.current.delete(key);
    waiting.current = waiting.current.filter((job) => job.key !== key);
    if (current.current?.key === key) current.current.stop.abort();
    flushSync(() => { setEntries((all) => all.filter((entry) => entry.key !== key)); setNotice("Photo removed."); });
    input.current?.focus(); // the button that had the focus is gone
  }

  function move(event: MouseEvent<HTMLButtonElement>, from: number, by: 1 | -1) {
    const button = event.currentTarget;
    flushSync(() => {
      setEntries((all) => {
        const next = [...all];
        next.splice(from + by, 0, ...next.splice(from, 1));
        return next;
      });
      setNotice(`Now photo ${from + by + 1} of ${entries.length}.`);
    });
    // At either end this button turns off, so the focus goes to the one that moves the photo back.
    const next = button.disabled ? (by < 0 ? button.nextElementSibling : button.previousElementSibling) : button;
    if (next instanceof HTMLElement) next.focus();
  }

  return (
    <section className="@container grid grid-cols-1 gap-md" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="font-serif text-subheading">Photos</h2>
      {entries.length > 0 && <ol className="grid grid-cols-1 gap-md">
        {entries.map(({ key, now, text, fileName }, index) => {
          const name = `photo ${index + 1}`;
          return (
            <li key={key} className="grid grid-cols-1 gap-sm rounded-card bg-surface p-md @min-[30rem]:grid-cols-[10rem_minmax(0,1fr)]">
              <div className="grid min-w-0 content-start gap-xs">
                {now.state === "stored" ? <div className="w-full max-w-40"><Photo photo={{ ...now.photo, description: text.trim() || null }} /></div>
                  : <p className="grid min-h-24 w-full max-w-40 place-items-center rounded-card bg-surface-sunken p-sm text-center text-control text-ink-soft">{now.state === "sending" ? "Sending…" : "Not saved"}</p>}
                {fileName && <p className="break-all text-ledger text-ink-soft">{fileName}</p>}
              </div>
              <div className="grid min-w-0 content-start gap-sm">
                {now.state === "failed" && <p className="rounded-md bg-risk-wash p-sm text-control text-risk-ink">{now.message}</p>}
                <label className="grid gap-xs text-control">What {name} shows
                  <input type="text" value={text} maxLength={MEDIA_DESCRIPTION_MAX} disabled={disabled} aria-describedby={`${id}-help`} aria-invalid={!storable(text) || undefined}
                    className="min-h-12 w-full rounded-[14px] border border-edge bg-surface px-sm text-base text-ink focus-ring disabled:bg-surface-sunken disabled:text-ink-disabled aria-invalid:border-risk-ink"
                    onChange={(event) => change(key, { text: event.target.value })} />
                </label>
                {!storable(text) && <p className="text-control text-risk-ink">Some characters here can’t be saved. Type the words again.</p>}
                <div className="flex flex-wrap gap-xs">
                  {now.state === "failed" && now.again && <PressButton size="sm" disabled={disabled} aria-label={`Try again to send ${name}`} onClick={() => sendAgain(key)}>Try again</PressButton>}
                  {entries.length > 1 && <PressButton size="sm" disabled={disabled || index === 0} aria-label={`Earlier: move ${name}`} onClick={(event) => move(event, index, -1)}>Earlier</PressButton>}
                  {entries.length > 1 && <PressButton size="sm" disabled={disabled || index === entries.length - 1} aria-label={`Later: move ${name}`} onClick={(event) => move(event, index, 1)}>Later</PressButton>}
                  <PressButton size="sm" disabled={disabled} aria-label={`Remove ${name}`} onClick={() => remove(key)}>Remove</PressButton>
                </div>
              </div>
            </li>
          );
        })}
      </ol>}
      {entries.length > 0 && <p id={`${id}-help`} className="text-control text-ink-soft">The words are read out to people who can’t see the photo. You can leave them out.</p>}
      <fieldset className="grid gap-xs" disabled={disabled || full}>
        <legend className="mb-xs text-control font-semibold">May you use the photos you add?</legend>
        {MEDIA_RIGHTS.map((right) => (
          <label key={right} className="flex min-h-11 items-center gap-sm text-control">
            <input type="radio" name={`${id}-rights`} className="focus-ring" checked={rights === right} onChange={() => { setRights(right); setNotice(""); }} />{RIGHTS_WORDS[right]}
          </label>
        ))}
        <label className={cn(SECONDARY_LINK, "relative mt-xs w-fit cursor-pointer", (disabled || full) && "cursor-not-allowed text-ink-disabled")}>
          Add photos
          <input ref={input} type="file" multiple accept={MEDIA_UPLOAD_TYPES.join(",")} className="sr-only" aria-describedby={`${id}-limits`}
            onClick={(event) => { if (!rights) { event.preventDefault(); setNotice("First say whether you may use the photos."); } }}
            onChange={(event) => { choose([...(event.target.files ?? [])]); event.target.value = ""; }} />
        </label>
      </fieldset>
      <p id={`${id}-limits`} className="text-control text-ink-soft">{full ? `This is full: ${count(limit, "photo", "photos")}.` : `JPEG, PNG or WebP, up to 10 MB each. ${count(limit - entries.length, "more fits", "more fit")}.`}</p>
      <p role="status" className="text-control">{[
        sending > 0 && `Sending ${count(sending, "photo", "photos")}. Keep this page open.`,
        refused > 0 && `${count(refused, "photo isn’t", "photos aren’t")} saved. Try again or remove ${refused === 1 ? "it" : "them"}.`,
        notice,
      ].filter(Boolean).join(" ")}</p>
    </section>
  );
}
