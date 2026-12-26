"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { CLUB_REPORT_DAYS, clubsQuerySchema, type ClubPlace, type ClubsRead } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { Photo } from "../../media/photo";
import { signInTo } from "../../people/people-api";
import { useFocusTrail } from "../../people/use-focus-trail";
import { focusIsFree } from "../../safety/free-focus";
import { ReportButton } from "../../safety/report-button";
import { useSettledPress } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { ClubsProblem, ClubsReader } from "../clubs-reader";
import { aboutCard, clubHref, CLUBS_HOME } from "../clubs-words";
import styles from "../clubs.module.css";
import { useClubsCommand } from "../use-clubs-command";
import { useClubsRead, type ClubsReading } from "../use-clubs-read";
import { useLastDone } from "../use-last-done";
import { PersonName } from "./person-name";
import { StartClub } from "./write-club";
import { YourPlace } from "./your-place";

/** One club, by the `id` in the address, or without an id a form for a new club. */
export function ClubScreen() {
  const clubId = useSearchParams()?.get("id") ?? null;
  if (clubId === null) return <ClubsReader isForm>{(accountId, check) => <StartClub key={accountId} accountId={accountId} check={check} />}</ClubsReader>;
  if (!clubsQuerySchema.safeParse({ view: "club", clubId }).success) {
    return <div className="grid gap-md"><h1 className="font-serif">Club</h1><p className="text-control">This link doesn’t lead to a club.</p><AllClubs /></div>;
  }
  return <ClubsReader>{(accountId, check) => <Club key={`${accountId} ${clubId}`} clubId={clubId} accountId={accountId} check={check} />}</ClubsReader>;
}

type Club = ClubsRead<"club">;
/** The last thing the person did, and where it put them. */
type Done = { words: string; place: ClubPlace };

function Club({ clubId, accountId, check }: { clubId: string; accountId: string | null; check: number }) {
  const reading = useClubsRead({ view: "club", clubId }, accountId, check), lastDone = useLastDone<Done>(check, reading.value);
  const router = useRouter(), code = reading.problem?.code;
  useEffect(() => { askForAge(code, router); }, [code, router]);
  return <ClubPage clubId={clubId} accountId={accountId} check={check} reading={reading} lastDone={lastDone} />;
}

function ClubPage({ clubId, accountId, check, reading: { value: club, problem, busy, read }, lastDone: { last, isFresh, isOld, done, drop } }: {
  clubId: string; accountId: string | null; check: number;
  reading: ClubsReading<"club">; lastDone: ReturnType<typeof useLastDone<Done>>;
}) {
  const isGone = problem?.code === "CLUBS_NOT_FOUND", reread = () => void read(), line = useRef<HTMLParagraphElement>(null);
  // The way on stays while that is asked again, and without an answer: a report may be open there, with words in it.
  const [wasGone, setWasGone] = useState(isGone), staysGone = isGone || (wasGone && (busy || problem?.code === "unknown"));
  if (staysGone !== wasGone) setWasGone(staysGone);
  // That there is no such club is an answer too.
  const sender = useClubsCommand(accountId ?? "", { shows: isGone ? "gone" : club, reread, check });
  const now = last && isOld ? last.place : null;
  // The words stand as long as the club doesn't say otherwise.
  const isSaid = last !== null && isFresh && (isOld || (club?.me?.place ?? "none") === last.place);
  const said = isSaid ? last.words : "";
  const settledPress = useSettledPress(JSON.stringify([club, said, now, problem?.words, sender.problem?.words]));
  // The button that was pressed goes, so the reader goes on at what it did.
  useEffect(() => { if (last && focusIsFree(null, line.current)) line.current?.focus(); }, [last]);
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
          {club.about ? <p className={`${styles.written} text-body`}>{club.about}</p> : null}
          {club.organisers && club.organisers.length > 0 ? <Organisers people={club.organisers} /> : null}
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
