"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { PressButton } from "@/components/terroir-ui/press-button";
import { CLUB_ABOUT_MAX, CLUB_AREA_MAX, clubAccessSchema, clubsCommandSchema, type ClubAccess, type ClubsRead } from "@/domains/pilot/clubs/port";
import type { AttachedPhotos } from "@/domains/pilot/media/port";
import { DISPLAY_NAME_MAX, NAME_FORBIDDEN } from "@/domains/pilot/people/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { PhotoPicker } from "../../media/photo-picker";
import { RISK_NOTICE, TextField, type Problems } from "../../people/form-parts";
import { useSettledPress } from "../../safety/settled-press";
import { INPUT, useAnswerGuard } from "../../setup/setup-api";
import { NOT_KNOWN, type Refused } from "../clubs-api";
import { ClubsProblem, needsAccount } from "../clubs-reader";
import { ACCESS_WORDS } from "../clubs-words";
import { answerOnItsWay, isClubChange, useClubsCommand, type ClubChange } from "../use-clubs-command";
import { cleanWords, isSame, keepWords, keptWords, storedWords, wordsIn, writeWords } from "./kept-words";
import { useUnsavedWords } from "./use-unsaved-words";

const ACCESS_ABOUT: Record<ClubAccess, string> = {
  public: "Anyone can find it, and every member of Terroir can join at once.",
  request: "Anyone can find it. An organiser says yes or no to each person.",
  private: "Only the people in it and the people you invite see it. Once somebody joins while it’s private, it can’t be opened up as long as they’re in it.",
};
const HIDDEN_CHARACTER = "There is a hidden character in this. Paste it as plain text, or type it again.";
const WRONG = {
  name: `Use up to ${DISPLAY_NAME_MAX} characters with a letter or a number in them, without an @, and not a name of Terroir’s own.`,
  area: HIDDEN_CHARACTER, about: HIDDEN_CHARACTER,
};

type Club = ClubsRead<"club">;
/** The club that was saved, and the version of it that this made. */
export type Saved = { clubId: string; clubVersion: number };
type Props = {
  accountId: string; /** The club as it was opened, or null for a new one. */ opened: Club | null;
  /** `isHere` says whether the person is still at the form, once whatever comes first is done. */ onSaved: (saved: Saved, isHere: () => boolean) => void; /** Where Cancel goes. */ backTo: string;
  /** Reads the club again, after anything but a yes. */ onRead?: () => void;
  /** Why it can't be saved any more, and whether there is a newer version to open instead. */ stop?: { words: string; hasNewer: boolean } | null; onNewest?: () => void;
};

/** Starts a club or changes one. The fields keep their own values, and the form reads them when it is sent. */
export function ClubForm({ accountId, opened, stop = null, onRead, onNewest, onSaved, backTo }: Props) {
  const clubId = opened?.clubId ?? null, version = opened?.clubVersion ?? null;
  const { send, busy: sending, problem: refused } = useClubsCommand(accountId, { reread: onRead });
  const [problems, setProblems] = useState<Problems>({});
  const [photos, setPhotos] = useState<AttachedPhotos | null>(null);
  const [kept, setKept] = useState(() => keptWords(accountId, clubId));
  // The first of these words may be from an older version of the club, however often the form was opened since.
  const typedOn = kept?.version ?? version;
  // What was sent and has no clear answer yet, here or in a form before this one. The same again does it once, but other
  // words, or the same without its photos, could make a second club.
  const [sent, setSent] = useState<ClubChange | null>(kept?.sent ?? null);
  // The form that sent it has gone, and this one waits for the answer.
  const [onItsWay, setOnItsWay] = useState(() => (sent ? answerOnItsWay(accountId, sent) : null)), busy = sending !== null || onItsWay !== null;
  // Saved, or left on purpose. The next page is on its way, and a press now would do it again.
  const [over, setOver] = useState<"saved" | "left" | null>(null);
  const form = useRef<HTMLFormElement>(null), submit = useRef<HTMLButtonElement>(null), hasLeft = useRef(false), wasAsking = useRef(false);
  const router = useRouter(), answerGuard = useAnswerGuard();
  const unsure = sent !== null && !busy, locked = busy || unsure || over !== null;
  // Something about their account may have to be put right before anybody can tell.
  const problem: Refused | null = !unsure ? refused : refused && needsAccount(refused) ? { ...NOT_KNOWN, code: refused.code } : NOT_KNOWN;
  // While nobody knows, sending it again still tells, so nothing else is said until then.
  const stopped = !busy && !unsure && over === null ? stop : null;
  const isDirty = () => form.current !== null && (sent !== null || !isSame(wordsIn(form.current), storedWords(opened)) || hasOtherPhotos(photos, opened));
  // Out of sight nobody can answer a question, and the words are kept.
  const { leaving, stay } = useUnsavedWords(() => over === null && !hasLeft.current && !form.current?.closest("[hidden]") && isDirty(), (asked) => { if (asked || over === "saved") hasLeft.current = true; });
  const settledPress = useSettledPress(JSON.stringify([leaving?.time, busy, unsure, over, problem?.words, stopped]));
  useLayoutEffect(() => { if (kept && form.current) writeWords(form.current, kept.words); }, [kept]);
  useEffect(() => { form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, [problems]);
  const isAsking = leaving !== null && over === null;
  // The question had the focus. The button is switched off while it is being saved.
  useEffect(() => {
    if (wasAsking.current && !isAsking && over !== "left") (submit.current?.disabled ? form : submit).current?.focus({ preventScroll: submit.current?.disabled });
    wasAsking.current = isAsking;
  }, [isAsking, over]);

  const drop = () => { keepWords(accountId, clubId, null); setKept(null); };
  function keep() {
    const words = wordsIn(form.current!);
    keepWords(accountId, clubId, isSame(words, storedWords(opened)) ? null : { version: typedOn, words });
  }
  /** Something else on the page may hold unsaved words too, such as a question to Ask, and stop it. */
  const mayGo = (to: string) => {
    hasLeft.current = true;
    hasLeft.current = requestWorkspaceNavigation(to);
    return hasLeft.current;
  };
  function cancel() {
    if (!mayGo(backTo)) return;
    drop();
    setOver("left");
    // The next page says "Loading…" first, and is so short then that the browser would stay at the end of it.
    window.scrollTo(0, 0);
    router.replace(backTo);
  }
  // What the person is sent elsewhere for, or nobody knows yet, is there when they come back.
  const leaves = busy ? "busy" : unsure ? "unsure" : problem && needsAccount(problem) ? "account" : "typed";
  function leave(to: string) {
    if (!mayGo(to)) return;
    if (leaves === "typed") drop();
    setOver("left");
    router.push(to);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (opened && !isDirty()) return cancel();
    const command = sent ?? read();
    if (command) void post(command);
  }

  async function post(command: ClubChange) {
    const isSamePage = answerGuard();
    // This form may be gone before the answer comes, and the next one has to know.
    if (sent === null) keepWords(accountId, clubId, { version: typedOn, words: wordsIn(form.current!), sent: command });
    setSent(command);
    setOnItsWay(null);
    const answer = await send(command, { isAgain: sent !== null, onItsWay });
    if (!answer || (!answer.ok && answer.unclear)) return;
    // The words may be others by now, typed in another form.
    const now = keptWords(accountId, clubId);
    if (now && JSON.stringify(now.sent) === JSON.stringify(command)) keepWords(accountId, clubId, answer.ok ? null : { ...now, sent: undefined });
    setSent(null);
    if (!answer.ok || !("clubVersion" in answer.value)) return;
    setKept(null);
    setOver("saved");
    onSaved(answer.value, () => isSamePage() && !hasLeft.current);
  }

  const goOn = useEffectEvent(() => { if (sent && onItsWay) void post(sent); });
  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) goOn(); });
    return () => { left = true; };
  }, []);

  /** What the fields say, or null when something in them can't be saved. */
  function read(): ClubChange | null {
    const { name, area, about, access } = cleanWords(wordsIn(form.current!)), details = { name, area: area || null, about: about || null, access, photos };
    const { success, data: command, error } = clubsCommandSchema.safeParse(
      opened ? { kind: "save_club", clubId, expectedVersion: version, ...details } : { kind: "start_club", ...details },
    );
    const wrong = new Set(error?.issues.map(({ path }) => path[0]));
    setProblems({
      name: !wrong.has("name") ? null : name === "" ? "Give the club a name." : NAME_FORBIDDEN.test(name) ? HIDDEN_CHARACTER : WRONG.name,
      area: wrong.has("area") ? WRONG.area : null, about: wrong.has("about") ? WRONG.about : null,
      photos: wrong.has("photos") ? "A photo isn’t ready yet. Wait for it, or remove it." : null,
    });
    return success && isClubChange(command) ? command : null;
  }

  const wrongWords = [problems.name, problems.area, problems.about].filter(Boolean).join(" ");
  return (
    <form ref={form} tabIndex={-1} onSubmit={save} onInput={keep} onClickCapture={settledPress} noValidate className="grid gap-lg focus-ring">
      {kept ? (
        <div className="grid justify-items-start gap-sm text-control">
          <p>
            {sent !== null && kept.sent ? `You sent this before.${kept.sent.photos?.photos.length ? " Its photos go with it, though this page doesn’t show them now." : ""}`
              : `You typed these words before. Photos aren’t kept, so check them too.${kept.version === version ? "" : " The club changed since then, so check everything before you save."}`}
          </p>
          <PressButton disabled={locked} onClick={() => { drop(); writeWords(form.current!, storedWords(opened)); form.current?.querySelector("input")?.focus(); }}>{opened ? "Show what is saved" : "Start with an empty form"}</PressButton>
        </div>
      ) : null}
      <TextField id="club" name="name" label="Name of the club" maxLength={DISPLAY_NAME_MAX} defaultValue={opened?.name} disabled={locked} dir="auto" autoCapitalize="words" autoComplete="off" problems={problems} />
      <TextField id="club" name="area" label="Town or region (optional)" hint="Everyone who sees the club sees this. Don’t write a street address." maxLength={CLUB_AREA_MAX} defaultValue={opened?.area ?? ""} disabled={locked} dir="auto" autoCapitalize="words" autoComplete="off" problems={problems} />
      <div>
        <label className="text-control" htmlFor="club-about">What is it about? (optional)</label>
        <p id="club-about-hint" className="text-control text-ink-soft">Up to {CLUB_ABOUT_MAX.toLocaleString("en-US")} characters.</p>
        <textarea id="club-about" name="about" dir="auto" rows={5} maxLength={CLUB_ABOUT_MAX} defaultValue={opened?.about ?? ""} disabled={locked} className={`${INPUT} min-h-32 py-xs`}
          aria-invalid={problems.about ? true : undefined} aria-describedby={problems.about ? "club-about-hint club-about-problem" : "club-about-hint"} />
        {problems.about ? <p id="club-about-problem" className={`mt-xs ${RISK_NOTICE}`}>{problems.about}</p> : null}
      </div>
      <fieldset disabled={locked} className="grid gap-xs">
        <legend className="mb-xs text-control">Who can join?</legend>
        {clubAccessSchema.options.map((access) => (
          <label key={access} className="grid min-h-11 grid-cols-[auto_1fr] items-start gap-x-sm rounded-card border border-rule bg-surface p-sm text-control has-[:checked]:border-mark">
            <input type="radio" name="access" value={access} defaultChecked={access === (opened?.access ?? "request")} className="row-span-2 mt-1 size-5 accent-mark focus-ring" />
            <span className="font-medium">{ACCESS_WORDS[access]}</span>
            <span className="text-ink-soft">
              {ACCESS_ABOUT[access]}{access === "private" && opened && opened.access !== "private" ? " People who are asking to join now lose their request, so answer them first." : ""}
            </span>
          </label>
        ))}
      </fieldset>
      <PhotoPicker accountId={accountId} opened={opened?.photos ?? []} onChange={setPhotos} disabled={locked} />
      {problems.photos && photos === null ? <p role="alert" className={RISK_NOTICE}>{problems.photos}</p> : null}
      {stopped ? (
        <div className="grid justify-items-start gap-sm">
          <ClubsProblem problem={{ code: "CLUBS_STALE", words: stopped.words }} />
          {stopped.hasNewer ? <PressButton onClick={() => { drop(); onNewest?.(); }}>Open the newest version</PressButton> : null}
        </div>
      ) : problem ? <ClubsProblem problem={problem} /> : null}
      {/* The wrong field may have the focus already, and then nobody would hear what is wrong with it. */}
      {wrongWords ? <p role="alert" className="sr-only">{wrongWords}</p> : null}
      {!isAsking ? (
        <div className="flex flex-wrap gap-xs">
          <PressButton ref={submit} type="submit" tone="primary" size="lg" busy={busy || over === "saved"} disabled={over !== null || stopped !== null}>{busy || over === "saved" ? "Saving…" : unsure ? "Send it again" : opened ? "Save" : "Start the club"}</PressButton>
          <PressButton size="lg" disabled={busy || over !== null} onClick={cancel}>Cancel</PressButton>
        </div>
      ) : <LeaveQuestion key={leaving.time} state={leaves} above={(stopped ?? problem)?.words} onStay={stay} onLeave={() => leave(leaving.to)} />}
    </form>
  );
}

const LEAVE_WORDS = {
  busy: { ask: "This is still being saved. If you leave now, you won’t see how it ends.", yes: "Leave anyway" },
  unsure: { ask: "We don’t know if this was saved. Stay and send it again to find out.", yes: "Leave anyway" },
  account: { ask: "This isn’t saved yet. The words you typed are still here when you come back. Photos aren’t.", yes: "Leave for now" },
  typed: { ask: "What you typed isn’t saved. It goes if you leave this page.", yes: "Leave without saving" },
};

function LeaveQuestion({ state, above, onStay, onLeave }: { state: keyof typeof LEAVE_WORDS; /** What the notice above it says. */ above: string | undefined; onStay: () => void; onLeave: () => void }) {
  const box = useRef<HTMLDivElement>(null), question = useRef<HTMLParagraphElement>(null);
  useEffect(() => { question.current?.focus(); }, []);
  // The whole of it, or a small phone would hide an answer behind the tab bar. Other words here or above it move it again.
  useEffect(() => { box.current?.scrollIntoView?.({ block: "nearest" }); }, [state, above]);
  return (
    <div ref={box} role="group" aria-label="Leave this page?" className="grid gap-sm rounded-card border border-rule bg-surface p-md">
      <p ref={question} tabIndex={-1} className="text-control focus-ring">{LEAVE_WORDS[state].ask}</p>
      <div className="flex flex-wrap gap-xs">
        <PressButton onClick={onStay}>Stay here</PressButton>
        <PressButton tone="danger" onClick={onLeave}>{LEAVE_WORDS[state].yes}</PressButton>
      </div>
    </div>
  );
}

/** Whether the photos or their descriptions are others than when the form was opened. One that isn't ready yet counts too. */
function hasOtherPhotos(photos: AttachedPhotos | null, opened: Club | null): boolean {
  const before = (opened?.photos ?? []).map(({ mediaId, description }) => ({ mediaId, description }));
  return photos === null || JSON.stringify(photos.photos) !== JSON.stringify(before);
}
