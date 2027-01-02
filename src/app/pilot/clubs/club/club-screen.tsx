"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { WrittenText } from "@/components/terroir-ui/written-text";
import { CLUB_REPORT_DAYS, clubsQuerySchema, type ClubPlace, type ClubsRead } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { Photo } from "../../media/photo";
import { signInTo } from "../../people/people-api";
import { useFocusTrail } from "../../people/use-focus-trail";
import { focusIsFree } from "../../safety/free-focus";
import { ReportButton } from "../../safety/report-button";
import { Moved, usePressGuard } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { ClubsProblem, ClubsReader } from "../clubs-reader";
import { aboutCard, clubHref, CLUBS_HOME } from "../clubs-words";
import styles from "../clubs.module.css";
import { ClubTastings } from "../event-list";
import { useClubsCommand } from "../use-clubs-command";
import { useClubsRead, type ClubsReading } from "../use-clubs-read";
import { useLastDone } from "../use-last-done";
import { hasKeptClub } from "./club-form";
import { ClubPeople } from "./club-people";
import { PersonName } from "./person-name";
import { EditClub, StartClub } from "./write-club";
import { YourPlace } from "./your-place";

/** One club, by the `id` in the address, with `show=edit` its form and with `show=people` who is in it. Without an id: a form for a new club. */
export function ClubScreen() {
  const params = useSearchParams(), clubId = params?.get("id") ?? null, show = params?.get("show");
  if (clubId === null) return <ClubsReader isForm>{(accountId, check) => <StartClub key={accountId} accountId={accountId} check={check} />}</ClubsReader>;
  if (!clubsQuerySchema.safeParse({ view: "club", clubId }).success) {
    return <div className="grid gap-md"><h1 className="font-serif">Club</h1><p className="text-control">This link doesn’t lead to a club.</p><AllClubs /></div>;
  }
  return <ClubsReader isForm={show === "edit"}>{(accountId, check) => <Club key={`${accountId} ${clubId}`} clubId={clubId} accountId={accountId} check={check} show={show} />}</ClubsReader>;
}

type Club = ClubsRead<"club">;
/** The last thing the person did, and where it put them. `saved`: the version of the club that they made. */
type Done = { words: string; place: ClubPlace; saved?: number };

function Club({ clubId, accountId, check, show }: { clubId: string; accountId: string | null; check: number; show: string | null | undefined }) {
  const reading = useClubsRead({ view: "club", clubId }, accountId, check), { value: club, problem, read } = reading;
  const lastDone = useLastDone<Done>(check, club), { last, done, drop } = lastDone;
  const router = useRouter(), code = problem?.code, isEditing = show === "edit" && accountId !== null;
  useEffect(() => { askForAge(code, router); }, [code, router]);

  const [shown, setShown] = useState(show);
  if (shown !== show) {
    setShown(show);
    // Whoever goes to another part of the page has read what was said. Only a change to the club is told on the next one.
    if (shown !== "edit" || last?.saved === undefined) drop();
  }
  // The club as its form was opened. The form stays with what was typed in it, whatever becomes of the club.
  // It opens from the newest read, or a change that was just saved would seem lost.
  const [opened, setOpened] = useState<Club | null>(null), isRead = club !== null && !problem && !reading.busy;
  // Words from before show also to somebody who can't change the club any more, to copy them or to hear if they were saved.
  const opens = isEditing && opened === null && isRead && (club.me?.can.includes("edit") || hasKeptClub(accountId, clubId));
  if (isEditing ? opens : opened !== null) setOpened(isEditing ? club : null);
  // Each part has its own title, and the one that says "Loading…" may have the focus when another part takes its place.
  const trail = useFocusTrail();

  return (
    <div tabIndex={-1} className="outline-none" {...trail}>
      {isEditing && (opened || club) ? (
        <EditClub
          clubId={clubId} reading={reading} opened={opened} accountId={accountId} onNewest={() => setOpened(club)}
          onSaved={async (saved, isHere) => {
            // First the change itself, or the words about it would stand beside what the club was before.
            await read();
            done({ words: "Your changes are saved.", place: "organiser", saved: "clubVersion" in saved ? saved.clubVersion : undefined });
            if (isHere()) router.replace(clubHref(clubId));
          }}
        />
      ) : show === "people" && club && accountId !== null ? <ClubPeople club={club} problem={problem} accountId={accountId} check={check} onRead={read} />
        : <ClubPage clubId={clubId} accountId={accountId} check={check} reading={reading} lastDone={lastDone} />}
    </div>
  );
}

function ClubPage({ clubId, accountId, check, reading: { value: club, mark, problem, busy, read }, lastDone: { last, isFresh, isOld, done, drop } }: {
  clubId: string; accountId: string | null; check: number;
  reading: ClubsReading<"club">; lastDone: ReturnType<typeof useLastDone<Done>>;
}) {
  const isGone = problem?.code === "CLUBS_NOT_FOUND", reread = () => void read(), line = useRef<HTMLParagraphElement>(null);
  // The way on stays while that is asked again, and without an answer: a report may be open there, with words in it.
  const [wasGone, setWasGone] = useState(isGone), staysGone = isGone || (wasGone && (busy || problem?.code === "unknown"));
  if (staysGone !== wasGone) setWasGone(staysGone);
  // That there is no such club is an answer too.
  const sender = useClubsCommand(accountId ?? "", { shows: isGone ? "gone" : club, reread, check });
  const now = last && isOld && last.saved === undefined ? last.place : null;
  // The words stand as long as the club doesn't say otherwise.
  const isSaid = last !== null && isFresh && (isOld || (club?.me?.place ?? "none") === last.place);
  const said = !isSaid ? "" : last.saved !== undefined && club !== null && club.clubVersion < last.saved ? `${last.words} This page still shows the club as it was.` : last.words;
  const { moved, settledPress } = usePressGuard(), drawn = JSON.stringify([club, said, now, problem?.words, sender.problem?.words]);
  useLayoutEffect(() => { moved(); }, [moved, drawn]);
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (last && focusIsFree(null, line.current)) line.current?.focus(); }, [last]);
  // It took the place of another part of this page, because the club went, and the focus with it.
  const [cameGone] = useState(isGone);
  useEffect(() => { if (cameGone && focusIsFree(null, line.current)) line.current?.focus(); }, [cameGone]);
  const trail = useFocusTrail();
  // Sending again finds it out and reads the club too, so one notice says that there was no answer.
  const isUnread = problem !== null && !isGone && !(problem.code === "unknown" && sender.problem?.code === "unknown");
  return (
    // One tree whether there is a club or not, so the title and the line below it keep the focus.
    <div tabIndex={-1} className="grid gap-lg outline-none" onClickCapture={settledPress} {...trail}>
      <header className={styles.head}>
        <h1 tabIndex={-1} className={`${club ? styles.name : ""} font-serif focus-ring`}>{club ? <bdi>{club.name}</bdi> : "Club"}</h1>
        {club ? <p className="mt-sm text-control text-ink-soft">{aboutCard(club)}</p> : null}
      </header>
      {/* Somebody who just left a private club knows why it is gone. */}
      <p ref={line} role="status" tabIndex={-1} className="text-control font-medium empty:hidden focus-ring">{said || (isGone ? problem.words : club || problem ? "" : "Loading…")}</p>
      {isUnread ? <ClubsProblem problem={problem} onRetry={reread} /> : null}
      {club ? (
        <>
          <YourPlace
            club={club} accountId={accountId} now={now} above={isUnread ? problem.words : undefined} sender={{ ...sender, send: (command) => { drop(); return sender.send(command); } }}
            onDone={(words, place) => { done({ words, place }); reread(); }} onAsk={() => { drop(); reread(); }}
          />
          {club.photos.length > 0 ? <div className="grid gap-sm">{club.photos.map((photo) => <Photo key={photo.mediaId} photo={photo} />)}</div> : null}
          {club.about ? <WrittenText text={club.about} className={`${styles.written} text-body`} /> : null}
          {club.organisers && club.organisers.length > 0 ? <Organisers people={club.organisers} /> : null}
          <Moved value={moved}><ClubTastings clubId={clubId} accountId={accountId} check={mark} mayPlan={club.me?.can.includes("edit") ?? false} /></Moved>
          <div><ReportButton item={{ kind: "club", id: clubId }} accountId={accountId} /></div>
        </>
      ) : null}
      {!club && sender.problem && sender.problem.code !== problem?.code ? <ClubsProblem problem={sender.problem} /> : null}
      {staysGone ? <NoClub clubId={clubId} accountId={accountId} hasLeft={said !== ""} /> : null}
    </div>
  );
}

function Organisers({ people }: { people: NonNullable<Club["organisers"]> }) {
  return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">Who runs it</h2>
      <ul className="mt-xs">
        {people.map((person, index) => <li key={person.state === "former" ? index : person.memberId}><PersonName person={person} /></li>)}
      </ul>
    </section>
  );
}

/** The ways on from a club that can't be found. They are the same for every such address, so they tell nobody that there is a club. */
function NoClub({ clubId, accountId, hasLeft }: { clubId: string; accountId: string | null; /** The person has just left it. */ hasLeft: boolean }) {
  return (
    <div className="grid justify-items-start gap-md text-control">
      {accountId === null ? (
        <>
          <p>If you’re in this club or invited to it, sign in to see it.</p>
          {/* Plain link: /login is a document-only entrance. */}
          <a href={signInTo(clubHref(clubId))} className={SECONDARY_LINK}>Sign in</a>
        </>
      ) : null}
      <AllClubs />
      {accountId === null || hasLeft ? null : (
        <div>
          <p>If you’re a member of Terroir and somebody else ended your place or your invite here in the last {CLUB_REPORT_DAYS} days, you can still report this club.</p>
          <ReportButton item={{ kind: "club", id: clubId }} accountId={accountId} />
        </div>
      )}
    </div>
  );
}

function AllClubs() {
  return <div><Link href={CLUBS_HOME} onClick={guarded(CLUBS_HOME)} className={SECONDARY_LINK}>All clubs</Link></div>;
}
