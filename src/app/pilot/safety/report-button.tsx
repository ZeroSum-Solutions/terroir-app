"use client";

import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Flag } from "lucide-react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { ITEM_KINDS, REASONS, type Reason, type ReportedItem } from "@/domains/pilot/safety/port";

import { caseUrl } from "./desk/desk-url";
import { tidyNote } from "./safety-api";
import { FieldProblem, SafetySheet, SheetProblem } from "./safety-sheet";
import styles from "./safety.module.css";
import { useSafetyCommand } from "./use-safety-command";

/**
 * A note as it would be sent. `isUnsure`: a report is on its way or never got an answer, so one may have been saved, perhaps with other
 * words. Once the reader was told that an earlier report still waits: a try with these very words got no answer, so they may be the ones.
 */
export type UnsentReport = { words: string; isUnsure: boolean };
export type ReportButtonProps = {
  /** What would be reported: its kind and its own id. For a person, `member_profile` and the member id. */
  item: ReportedItem;
  /** The signed-in account the page was read for, or null for a visitor. */
  accountId: string | null;
  /**
   * Told what is typed here and not sent, for a page that can lose the item while somebody reports it. That is null when the button
   * comes onto the page, without a note, and once the report was sent. When an earlier report still waits, this one was not saved, and it
   * is null once the reader has closed the sheet that says so. After "Not now" the note stays here. Nothing is told when the page takes
   * the button away: what it was told last is what goes with it. Another function is told from the next change on.
   */
  onUnsent?: (unsent: UnsentReport | null) => void;
};

/** True around items whose case a report by this reader opens to them, so that the sheet leads on to it. Only the desk knows that. */
export const OpensCase = createContext(false);

const NOTE_MAX = 1000;
const SENT = {
  done: { title: "Report sent", text: "A moderator will look at it. Nobody is told who reported it." },
  // Only who is in a chat reads it. This sheet isn't told how many that are, so its words hold for a club's chat too.
  doneInChat: { title: "Report sent", text: "A moderator will look at it. We tell nobody who reported it, but the person who wrote it may guess." },
  unchanged: { title: "You already reported this", text: "Your earlier report still waits for a moderator. Nothing new was sent." },
} as const;

/** Reports any item to the moderators. Shows nothing to a visitor. */
export function ReportButton({ item, accountId, onUnsent }: ReportButtonProps) {
  if (accountId === null) return null;
  // The note is private to who typed it and about one item, so another account or item starts empty.
  return <Report key={`${accountId} ${item.kind} ${item.id}`} item={item} accountId={accountId} onUnsent={onUnsent} />;
}

function Report({ item, accountId, onUnsent }: ReportButtonProps & { accountId: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason | null>(null);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState<"reason" | "note" | null>(null);
  const [tries, setTries] = useState(0);
  const [sent, setSent] = useState<keyof typeof SENT | null>(null);
  const opensCase = useContext(OpensCase);
  /** The notes of the tries that never got an answer, null for one without. No later refusal is about those. */
  const [lost, setLost] = useState<(string | null)[]>([]);
  const { send, busy, problem, reset } = useSafetyCommand(accountId, ({ code }) => { if (code === "unknown") setLost([...lost, tidyNote(note)]); });
  const opener = useRef<HTMLButtonElement>(null);
  const firstReason = useRef<HTMLInputElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const what = ITEM_KINDS[item.kind];
  const isPrivate = item.kind === "message";

  const words = sent === null || sent === "unchanged" ? tidyNote(note) : null;
  const isUnsure = words !== null && (busy || (sent === null ? lost.length > 0 : lost.includes(words)));
  const tell = useRef(onUnsent);
  useEffect(() => { tell.current = onUnsent; });
  useEffect(() => { tell.current?.(words === null ? null : { words, isUnsure }); }, [words, isUnsure]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const words = tidyNote(note);
    const lacks = reason === null ? "reason" : reason === "other" && words === null ? "note" : null;
    setMissing(lacks);
    setTries((count) => count + 1);
    if (reason === null) return firstReason.current?.focus();
    if (lacks === "note") return noteField.current?.focus();
    const result = await send({ kind: "report", item: { kind: item.kind, id: item.id }, reason, note: words });
    if (result?.kind === "report") setSent(result.outcome === "done" && isPrivate ? "doneInChat" : result.outcome);
  }

  /** What was typed stays until it is sent, so a sheet closed by mistake loses nothing. */
  function close() {
    setOpen(false);
    setMissing(null);
    reset();
    if (sent === null) return;
    setSent(null);
    setLost([]);
    setReason(null);
    setNote("");
  }

  return (
    <>
      <button ref={opener} type="button" className={`${styles.trigger} focus-ring`} aria-label={`Report this ${what}`} onClick={() => setOpen(true)}>
        <Flag size={18} aria-hidden="true" />Report
      </button>
      {open ? (
        <SafetySheet title={sent === null ? `Report this ${what}` : SENT[sent].title} opener={opener} notice={missing ? `${missing} ${tries}` : problem} busy={busy} onClose={close}>
          {sent !== null ? (
            <>
              <p className={styles.text}>{SENT[sent].text}</p>
              {opensCase ? <Link href={caseUrl(item, "open")} className="inline-flex min-h-11 items-center justify-self-start text-control font-semibold underline focus-ring">Open the case</Link> : null}
              <div className={styles.actions}><PressButton onClick={close}>Close</PressButton></div>
            </>
          ) : (
            <form noValidate onSubmit={submit} className={styles.form}>
              <p className={styles.text}>Moderators get a copy of it as it is now. They see what you write here, but not who you are.{isPrivate ? " We don’t tell the person who wrote it, but they may guess, most of all in a chat of two." : ""}</p>
              <fieldset disabled={busy} className={styles.reasons} aria-describedby={missing === "reason" ? `${id}-reason` : undefined}>
                <legend className={styles.label}>What is wrong with it?</legend>
                {missing === "reason" ? <FieldProblem key={tries} id={`${id}-reason`}>Choose what is wrong first.</FieldProblem> : null}
                {(Object.keys(REASONS) as Reason[]).map((key, index) => (
                  <label key={key} className={styles.reason}>
                    <input ref={index === 0 ? firstReason : undefined} type="radio" name={`${id}-reasons`} checked={reason === key} onChange={() => { setReason(key); setMissing(null); }} />
                    {REASONS[key]}
                  </label>
                ))}
              </fieldset>
              <label className={styles.label}>
                {reason === "other" ? "Say what is wrong" : "Anything to add? (optional)"}
                <textarea
                  ref={noteField} value={note} maxLength={NOTE_MAX} rows={3} disabled={busy} className={`${styles.note} focus-ring`}
                  aria-invalid={missing === "note" || undefined} aria-describedby={missing === "note" ? `${id}-note` : undefined}
                  onChange={(event) => { setNote(event.target.value); setMissing(null); }}
                />
              </label>
              {missing === "note" ? <FieldProblem key={tries} id={`${id}-note`}>Say what is wrong first.</FieldProblem> : null}
              {note.length > NOTE_MAX - 100 ? <p className={styles.text}>{note.length} of {NOTE_MAX} characters</p> : null}
              {problem ? <SheetProblem>{problem}</SheetProblem> : null}
              <div className={styles.actions}>
                <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Sending…" : "Send report"}</PressButton>
                <PressButton disabled={busy} onClick={close}>Not now</PressButton>
              </div>
            </form>
          )}
        </SafetySheet>
      ) : null}
    </>
  );
}
