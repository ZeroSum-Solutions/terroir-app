"use client";

import { useState } from "react";

import type { MyProfile } from "@/domains/pilot/people/port";
import { HeldScreen } from "../../setup/held-screen";
import { NotJoinedCard, SignedOutCard } from "../standing-cards";
import { SaidLine, useMe, whileUnknown } from "../use-me";
import { MissingAnswer, missingAnswer } from "./missing-answer";
import { ProfileForm } from "./profile-form";

/** A member's own profile: the name, who can see it, and an answer that is missing. Nobody else ever sees this page. */
export function MeClient() {
  const page = useMe();
  const [cleared, setCleared] = useState(0);
  /** The profile as the last save left it, until a read brings a newer one. */
  const [saved, setSaved] = useState<MyProfile | null>(null);
  const { state, said } = page;
  const me = state.kind === "signed-in" ? state.me : null;
  const missing = me?.state === "joined" ? missingAnswer(me) : null;

  if (state.kind === "visitor") return <SignedOutCard page="/pilot/people/me">Sign in to see your profile.</SignedOutCard>;
  if (me === null) return whileUnknown(page);
  if (me.state === "not_joined") return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain}>
        <NotJoinedCard>Join with this account to get a profile.</NotJoinedCard>
      </HeldScreen>
    </div>
  );

  const profile = saved && saved.memberId === me.profile.memberId && saved.profileVersion > me.profile.profileVersion ? saved : me.profile;
  const shared = { accountId: me.accountId, onSomeoneElse: page.someoneElse, onRefresh: page.refresh };
  return (
    <div className="grid gap-lg">
      <SaidLine said={said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain} onClear={() => setCleared((value) => value + 1)}>
        <div key={me.accountId} className="grid gap-lg">
          {missing ? <MissingAnswer key={missing} missing={missing} {...shared} onDone={(words) => { page.done(words, true); page.refresh(); }} /> : null}
          <ProfileForm profile={profile} ready={missing === null} cleared={cleared} {...shared} onSaved={(next) => { setSaved(next); page.unsay(); page.refresh(); }} />
        </div>
      </HeldScreen>
    </div>
  );
}
