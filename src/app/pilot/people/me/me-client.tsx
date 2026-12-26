"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { MyProfile } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { HeldScreen } from "../../setup/held-screen";
import { NotJoinedCard, SignedOutCard } from "../standing-cards";
import { STILL_UNKNOWN } from "../use-command";
import { useFocusTrail } from "../use-focus-trail";
import { ENDED, SaidLine, useMe, whileUnknown } from "../use-me";
import { DownloadRecords } from "./download-records";
import { MissingAnswer } from "./missing-answer";
import { ProfileForm } from "./profile-form";
import { TakeBack } from "./take-back";
import { answerTo, useAnswers } from "./use-answers";

const PEOPLE = "/pilot/people";
/** Closing drops everything, so it doesn't matter what was typed or sent here. It stays true beside a new profile. */
const CLOSED = { tone: "risk", takesFocus: true, fresh: true, text: "Your earlier profile was closed on another page or device. Nothing you changed on it is kept." } as const;

/** A member's own profile: the name, who can see it, and an answer that is missing. Nobody else ever sees this page. */
export function MeClient() {
  const page = useMe();
  const [cleared, setCleared] = useState(0);
  /** The profile as the last save left it, until a read brings a newer one. */
  const [saved, setSaved] = useState<MyProfile | null>(null);
  /** A save of the profile was sent and has no clear reply yet. */
  const [saving, setSaving] = useState(false);
  const { state, said, unsay, held } = page;
  /** The profile that this page last showed. When its account has none now, or a new one, the form went without a word. */
  const [last, setLast] = useState<{ accountId: string; memberId: string | null } | null>(null);
  const [closed, setClosed] = useState(false);
  const restart = () => { setClosed(false); unsay(); };
  const isSaving = useRef(saving);
  useEffect(() => { isSaving.current = saving; });
  const answers = useAnswers(page, { onSend: restart, onSomeoneElse: (message, unknown) => someoneElse(message, unknown || isSaving.current) });
  const { me, missing, memberId } = answers, isOpen = useRef(answers.open);
  useEffect(() => { isOpen.current = answers.open; });
  const trail = useFocusTrail();
  const nothingOpen = () => { setSaving(false); answers.nothingOpen(); };
  // Whoever is here has no profile, so what is open was not theirs, or went with it. Nobody knows whose account is turned off.
  if ((me?.state === "not_joined" || state.kind === "turned-off") && (saving || answers.open)) nothingOpen();

  if (me && (last?.accountId !== me.accountId || last.memberId !== memberId)) {
    setClosed(last?.accountId === me.accountId && last.memberId !== null);
    setLast({ accountId: me.accountId, memberId });
  }
  if (closed && (held !== null || me === null)) setClosed(false);
  // What was said before that was about the profile that is gone.
  useEffect(() => { if (closed) unsay(); }, [closed, unsay]);

  if (state.kind === "visitor") return (
    <div className="grid gap-lg">
      <SaidLine said={saving || answers.open ? ENDED : said} />
      <SignedOutCard page="/pilot/people/me">Sign in to see your profile.</SignedOutCard>
    </div>
  );
  if (me === null) return whileUnknown(page);
  if (me.state === "not_joined") return (
    <div className="grid gap-lg">
      <SaidLine said={closed ? CLOSED : said} />
      <HeldScreen held={held} onRetry={page.checkAgain}>
        <div tabIndex={-1} {...trail} className="grid gap-lg outline-none">
          <NotJoinedCard>Join with this account to get a profile.</NotJoinedCard>
          <DownloadRecords me={me} held={held !== null} />
        </div>
      </HeldScreen>
    </div>
  );

  const profile = saved && saved.memberId === me.profile.memberId && saved.profileVersion > me.profile.profileVersion ? saved : me.profile;
  // What still has no answer stays open, in the other form too: if nobody is signed in now, the page tells them that.
  function someoneElse(message: string, unknown: boolean) {
    if (!unknown) nothingOpen();
    page.someoneElse(unknown ? `${message} ${STILL_UNKNOWN}` : message);
  }
  return (
    <div className="grid gap-lg">
      <SaidLine said={closed ? CLOSED : answers.isPast ? null : said} />
      <HeldScreen held={held} onRetry={page.checkAgain} onClear={() => setCleared((value) => value + 1)}>
        {/* Someone who closed their profile and joined again has a new one, which nothing typed for the old one may change. */}
        <div key={memberId} tabIndex={-1} {...trail} className="grid gap-lg outline-none">
          {missing ? <MissingAnswer key={missing} missing={missing} hidden={me.consent === "withdrawn"} cleared={cleared} {...answers.partOf(answerTo(missing))} /> : null}
          <ProfileForm profile={profile} owes={{ age: !me.ageConfirmed, consent: me.consent !== "given" }} heard={answers.heard} times={answers.times}
            accountId={me.accountId} cleared={cleared} onRefresh={page.refresh}
            onSomeoneElse={(message, unknown) => someoneElse(message, unknown || isOpen.current)}
            onOpen={setSaving} onSaved={(next) => { setSaved(next); restart(); page.refresh(); }} />
          <Link href={PEOPLE} onClick={guarded(PEOPLE)} className={`${SECONDARY_LINK} justify-self-start`}>Find people and see your followers</Link>
          <DownloadRecords me={me} held={held !== null} />
          {me.consent === "withdrawn" ? null : <TakeBack cleared={cleared} {...answers.partOf("no")} />}
        </div>
      </HeldScreen>
    </div>
  );
}
