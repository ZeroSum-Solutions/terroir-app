"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { CLUB_REPORT_DAYS, clubsQuerySchema, type ClubsRead } from "@/domains/pilot/clubs/port";
import { askForAge } from "@/lib/pilot/age-visit";
import { guarded } from "@/lib/pilot/guarded-link";

import { Photo } from "../../media/photo";
import { signInTo } from "../../people/people-api";
import { useFocusTrail } from "../../people/use-focus-trail";
import { ReportButton } from "../../safety/report-button";
import { useSettledPress } from "../../safety/settled-press";
import { CARD } from "../../setup/setup-api";
import { ClubsProblem, ClubsReader } from "../clubs-reader";
import { aboutCard, clubHref, CLUBS_HOME } from "../clubs-words";
import styles from "../clubs.module.css";
import { useClubsRead } from "../use-clubs-read";
import { PersonName } from "./person-name";

/** One club, by the `id` in the address. */
export function ClubScreen() {
  const clubId = useSearchParams()?.get("id") ?? null;
  if (clubId === null || !clubsQuerySchema.safeParse({ view: "club", clubId }).success) {
    return <div className="grid gap-md"><h1 className="font-serif">Club</h1><p className="text-control">This link doesn’t lead to a club.</p><AllClubs /></div>;
  }
  return <ClubsReader>{(accountId, check) => <Club key={`${accountId} ${clubId}`} clubId={clubId} accountId={accountId} check={check} />}</ClubsReader>;
}

type Club = ClubsRead<"club">;

function Club({ clubId, accountId, check }: { clubId: string; accountId: string | null; check: number }) {
  const { value: club, problem, busy, read } = useClubsRead({ view: "club", clubId }, accountId, check);
  const router = useRouter(), code = problem?.code, isGone = code === "CLUBS_NOT_FOUND";
  useEffect(() => { askForAge(code, router); }, [code, router]);
  // The way on stays while that is asked again, and without an answer: a report may be open there, with words in it.
  const [wasGone, setWasGone] = useState(isGone), staysGone = isGone || (wasGone && (busy || code === "unknown"));
  if (staysGone !== wasGone) setWasGone(staysGone);
  const settledPress = useSettledPress(JSON.stringify([club, problem?.words]));
  const trail = useFocusTrail();
  return (
    // One tree whether there is a club or not, so the title and the line below it keep the focus.
    <div tabIndex={-1} className="grid gap-lg outline-none" onClickCapture={settledPress} {...trail}>
      <header className={styles.head}>
        <h1 tabIndex={-1} className={`${club ? styles.name : ""} font-serif focus-ring`}>{club ? <bdi>{club.name}</bdi> : "Club"}</h1>
        {club ? <p className="mt-sm text-control text-ink-soft">{aboutCard(club)}</p> : null}
      </header>
      <p role="status" tabIndex={-1} className="text-control font-medium empty:hidden focus-ring">{isGone ? problem?.words : club || problem ? "" : "Loading…"}</p>
      {problem && !isGone ? <ClubsProblem problem={problem} onRetry={() => void read()} /> : null}
      {club ? (
        <>
          {club.photos.length > 0 ? <div className="grid gap-sm">{club.photos.map((photo) => <Photo key={photo.mediaId} photo={photo} />)}</div> : null}
          {club.about ? <p className={`${styles.written} text-body`}>{club.about}</p> : null}
          {club.organisers && club.organisers.length > 0 ? <Organisers people={club.organisers} /> : null}
          <div><ReportButton item={{ kind: "club", id: clubId }} accountId={accountId} /></div>
        </>
      ) : null}
      {staysGone ? <NoClub clubId={clubId} accountId={accountId} /> : null}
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
function NoClub({ clubId, accountId }: { clubId: string; accountId: string | null }) {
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
      {accountId === null ? null : (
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
