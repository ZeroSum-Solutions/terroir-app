"use client";

import { useEffect, useRef, useState } from "react";

import type { MyMembership, MyProfile } from "@/domains/pilot/people/port";
import { HeldScreen } from "../../setup/held-screen";
import { NotJoinedCard, SignedOutCard } from "../standing-cards";
import { SaidLine, useMe, whileUnknown } from "../use-me";
import { isAnswered, MissingAnswer, missingAnswer, WORDS, type Missing } from "./missing-answer";
import { ProfileForm } from "./profile-form";

/** Said in place of a page that went with the sign-in. It tells nothing about the person, because anyone may read it now. */
const ENDED = { tone: "risk", takesFocus: true, fresh: true, text: "The sign-in ended before we knew if the last change was saved. Sign in again to see what is stored." } as const;

/** A member's own profile: the name, who can see it, and an answer that is missing. Nobody else ever sees this page. */
export function MeClient() {
  const page = useMe();
  const [cleared, setCleared] = useState(0);
  /** The profile as the last save left it, until a read brings a newer one. */
  const [saved, setSaved] = useState<MyProfile | null>(null);
  /** Answers given since `read` came. They count until the next read, which may fail, so nobody is asked twice. */
  const [given, setGiven] = useState<{ read: MyMembership; age?: true; consent?: true } | null>(null);
  /** What was sent and has no clear reply yet: a save of the profile, and a missing answer with whose it is. */
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState<{ memberId: string; missing: Missing } | null>(null);
  const { state, said, done } = page;
  const read = state.kind === "signed-in" ? state.me : null;
  // A read can come while an answer is on its way. The answer is newer than that one too.
  const latest = useRef(read);
  useEffect(() => { latest.current = read; });
  const now = given?.read === read ? given : null;
  const me = read?.state !== "joined" || !now ? read
    : { ...read, ageConfirmed: now.age ?? read.ageConfirmed, consent: now.consent ? "given" as const : read.consent };
  const missing = me?.state === "joined" ? missingAnswer(me) : null;

  /** An answer that is stored, whether its reply or a read said so first. That took its card away. */
  const [found, setFound] = useState<{ what: Missing } | null>(null);
  if (asked && me?.state === "joined") {
    const theirs = me.profile.memberId === asked.memberId;
    if (!theirs || isAnswered(me, asked.missing)) {
      setAsked(null);
      if (theirs) setFound({ what: asked.missing });
    }
  }
  useEffect(() => { if (found) done(WORDS[found.what].done, { takesFocus: true }); }, [found, done]);
  const nothingOpen = () => { setSaving(false); setAsked(null); };
  // Whoever is here has no profile, so what is open was not theirs, or went with it.
  if (me?.state === "not_joined" && (saving || asked)) nothingOpen();

  if (state.kind === "visitor") return (
    <div className="grid gap-lg">
      <SaidLine said={saving || asked ? ENDED : said} />
      <SignedOutCard page="/pilot/people/me">Sign in to see your profile.</SignedOutCard>
    </div>
  );
  if (me === null) return whileUnknown(page);
  if (me.state === "not_joined") return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain}>
        <NotJoinedCard>Join with this account to get a profile.</NotJoinedCard>
      </HeldScreen>
    </div>
  );

  const { memberId } = me.profile;
  const profile = saved && saved.memberId === memberId && saved.profileVersion > me.profile.profileVersion ? saved : me.profile;
  const someoneElse = (message: string) => { nothingOpen(); page.someoneElse(message); };
  const shared = { accountId: me.accountId, cleared, onSomeoneElse: someoneElse, onRefresh: page.refresh };
  function answered(what: Missing) {
    const upTo = latest.current!;
    setGiven((last) => ({ ...(last?.read === upTo ? last : null), read: upTo, ...(what === "age" ? { age: true } : { consent: true }) }));
    page.refresh();
  }
  return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain} onClear={() => setCleared((value) => value + 1)}>
        {/* Someone who closed their profile and joined again has a new one, which nothing typed for the old one may change. */}
        <div key={memberId} className="grid gap-lg">
          {missing ? (
            <MissingAnswer key={missing} missing={missing} hidden={me.consent === "withdrawn"} {...shared}
              onSend={() => { page.unsay(); setAsked({ memberId, missing }); }} onRefused={() => setAsked(null)} onDone={() => answered(missing)} />
          ) : null}
          <ProfileForm profile={profile} ready={missing === null} {...shared} onOpen={setSaving} onSaved={(next) => { setSaved(next); page.unsay(); page.refresh(); }} />
        </div>
      </HeldScreen>
    </div>
  );
}
