"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { MyMembership, MyProfile } from "@/domains/pilot/people/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { HeldScreen } from "../../setup/held-screen";
import { NotJoinedCard, SignedOutCard } from "../standing-cards";
import { STILL_UNKNOWN } from "../use-command";
import { useFocusTrail } from "../use-focus-trail";
import { ENDED, SaidLine, useMe, whileUnknown } from "../use-me";
import { isAnswered, MissingAnswer, missingAnswer, questionOf, WORDS, type Missing } from "./missing-answer";
import { ProfileForm, type Heard, type Times } from "./profile-form";

const PEOPLE = "/pilot/people";
/** Closing drops everything, so it doesn't matter what was typed or sent here. It stays true beside a new profile. */
const CLOSED = { tone: "risk", takesFocus: true, fresh: true, text: "Your earlier profile was closed on another page or device. Nothing you changed on it is kept." } as const;

const NEVER: Times = { age: 0, consent: 0 };

/** A member's own profile: the name, who can see it, and an answer that is missing. Nobody else ever sees this page. */
export function MeClient() {
  const page = useMe();
  const [cleared, setCleared] = useState(0);
  /** The profile as the last save left it, until a read brings a newer one. */
  const [saved, setSaved] = useState<MyProfile | null>(null);
  /** Answers given since `read` came. They count until the next read, which may fail, so nobody is asked twice. */
  const [given, setGiven] = useState<{ read: MyMembership; age?: true; consent?: true } | null>(null);
  /** What was sent and has no clear reply yet: a save of the profile, and one answer to each question with whose it is. */
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState<{ memberId: string; missing: Missing }[]>([]);
  const toOthers = (missing: Missing) => asked.filter((one) => questionOf(one.missing) !== questionOf(missing));
  const { state, said, done, unsay, held } = page;
  const isOpen = useRef({ saving, asked, held });
  useEffect(() => { isOpen.current = { saving, asked, held }; });
  const read = state.kind === "signed-in" ? state.me : null;
  // A read can come while an answer is on its way. The answer is newer than that one too.
  const latest = useRef(read);
  useEffect(() => { latest.current = read; });
  const now = given?.read === read ? given : null;
  const me = read?.state !== "joined" || !now ? read
    : { ...read, ageConfirmed: now.age ?? read.ageConfirmed, consent: now.consent ? "given" as const : read.consent };
  const missing = me?.state === "joined" ? missingAnswer(me) : null;
  const memberId = me?.state === "joined" ? me.profile.memberId : null;
  const heard = useMemo<Heard>(() => now ? { age: now.age, consent: now.consent }
    : read?.state === "joined" ? { ...(read.ageConfirmed && { age: true }), ...(read.consent === "given" && { consent: true }) } : {}, [now, read]);

  /** The card on the page. It goes once its answer is stored, whether a reply or a read said so, and whoever gave it. */
  const [card, setCard] = useState<{ memberId: string; missing: Missing } | null>(null);
  /** `here`: it was sent from this page. `times`: how often each question went from it that way. */
  const [found, setFound] = useState<{ what: Missing; here: boolean; times: Times } | null>(null);
  const times = found?.times ?? NEVER;
  if (me?.state === "joined" && memberId !== null) {
    if (card?.memberId === memberId && card.missing !== missing && isAnswered(me, card.missing)) {
      const what = questionOf(card.missing);
      setFound({ what: card.missing, here: toOthers(card.missing).length < asked.length, times: { ...times, [what]: times[what] + 1 } });
    }
    if (card?.memberId !== memberId || card.missing !== missing) { if (card || missing) setCard(missing && { memberId, missing }); }
    const open = asked.filter((one) => one.memberId === memberId && !isAnswered(me, one.missing));
    if (open.length < asked.length) setAsked(open);
  }
  // The focus was in the card, or the person went on to the profile and is typing there. For an answer from another device
  // the line only shows: it may come when nothing had the focus, and would then scroll the page away. The same goes for one that
  // comes while the page is held, because the page gives the focus back to where it was.
  useEffect(() => { if (found) done(WORDS[found.what].done, { takesFocus: found.here && isOpen.current.held === null && document.activeElement === document.body }); }, [found, done]);
  const trail = useFocusTrail();
  const nothingOpen = () => { setSaving(false); setAsked([]); };
  // Whoever is here has no profile, so what is open was not theirs, or went with it. Nobody knows whose account is turned off.
  if ((me?.state === "not_joined" || state.kind === "turned-off") && (saving || asked.length > 0)) nothingOpen();

  /** The profile that this page last showed. When its account has none now, or a new one, the form went without a word. */
  const [last, setLast] = useState<{ accountId: string; memberId: string | null } | null>(null);
  const [closed, setClosed] = useState(false);
  if (me && (last?.accountId !== me.accountId || last.memberId !== memberId)) {
    setClosed(last?.accountId === me.accountId && last.memberId !== null);
    setLast({ accountId: me.accountId, memberId });
  }
  if (closed && (held !== null || me === null)) setClosed(false);
  // What was said before that was about the profile that is gone.
  useEffect(() => { if (closed) unsay(); }, [closed, unsay]);

  if (state.kind === "visitor") return (
    <div className="grid gap-lg">
      <SaidLine said={saving || asked.length > 0 ? ENDED : said} />
      <SignedOutCard page="/pilot/people/me">Sign in to see your profile.</SignedOutCard>
    </div>
  );
  if (me === null) return whileUnknown(page);
  if (me.state === "not_joined") return (
    <div className="grid gap-lg">
      <SaidLine said={closed ? CLOSED : said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain}>
        <NotJoinedCard>Join with this account to get a profile.</NotJoinedCard>
      </HeldScreen>
    </div>
  );

  const profile = saved && saved.memberId === me.profile.memberId && saved.profileVersion > me.profile.profileVersion ? saved : me.profile;
  // What still has no answer stays open, in the other form too: if nobody is signed in now, the page tells them that.
  function someoneElse(message: string, unknown: boolean) {
    if (!unknown) nothingOpen();
    page.someoneElse(unknown ? `${message} ${STILL_UNKNOWN}` : message);
  }
  const shared = { accountId: me.accountId, cleared, onRefresh: page.refresh };
  const restart = () => { setClosed(false); unsay(); };
  /** The question that the line says is answered is asked again. */
  const isPast = (["age", "outdated"] as const).some((what) => said?.text === WORDS[what].done && !isAnswered(me, what));
  function answered(what: Missing) {
    const upTo = latest.current!;
    setGiven((last) => ({ ...(last?.read === upTo ? last : null), read: upTo, ...(what === "age" ? { age: true } : { consent: true }) }));
    page.refresh();
  }
  return (
    <div className="grid gap-lg">
      <SaidLine said={closed ? CLOSED : isPast ? null : said} />
      <HeldScreen held={page.held} onRetry={page.checkAgain} onClear={() => setCleared((value) => value + 1)}>
        {/* Someone who closed their profile and joined again has a new one, which nothing typed for the old one may change. */}
        <div key={memberId} tabIndex={-1} {...trail} className="grid gap-lg outline-none">
          {missing ? (
            <MissingAnswer key={missing} missing={missing} hidden={me.consent === "withdrawn"} open={asked.length > 0} lost={toOthers(missing).length < asked.length} {...shared}
              onSomeoneElse={(message, unknown) => someoneElse(message, unknown || isOpen.current.saving)}
              onSend={() => { restart(); setAsked([...toOthers(missing), { memberId: me.profile.memberId, missing }]); }}
              onRefused={() => setAsked((last) => last.filter((one) => one.missing !== missing))} onDone={() => answered(missing)} />
          ) : null}
          <ProfileForm profile={profile} owes={{ age: !me.ageConfirmed, consent: me.consent !== "given" }} heard={heard} times={times} {...shared}
            onSomeoneElse={(message, unknown) => someoneElse(message, unknown || isOpen.current.asked.length > 0)}
            onOpen={setSaving} onSaved={(next) => { setSaved(next); restart(); page.refresh(); }} />
          <Link href={PEOPLE} onClick={guarded(PEOPLE)} className={`${SECONDARY_LINK} justify-self-start`}>Find people and see your followers</Link>
        </div>
      </HeldScreen>
    </div>
  );
}
