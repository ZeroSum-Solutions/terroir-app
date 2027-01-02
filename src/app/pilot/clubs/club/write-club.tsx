"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import type { ClubsRead } from "@/domains/pilot/clubs/port";
import { guarded } from "@/lib/pilot/guarded-link";

import { signInTo } from "../../people/people-api";
import { PRIMARY_LINK } from "../../setup/setup-api";
import { ClubsProblem } from "../clubs-reader";
import { CLUB_PAGE, clubHref, CLUBS_HOME } from "../clubs-words";
import { useClubsRead, type ClubsReading } from "../use-clubs-read";
import type { FormFrame, Stop } from "../sent-form";
import type { ClubChange } from "../use-clubs-command";
import { ClubForm } from "./club-form";

/** The page without a club in its address: a form for a new one. */
export function StartClub({ accountId, check }: { accountId: string | null; check: number }) {
  return (
    <div className="grid gap-lg">
      <header>
        <h1 tabIndex={-1} className="font-serif focus-ring">Start a club</h1>
        <p className="mt-sm text-control text-ink-soft">You run it. Later you can ask other members to run it with you.</p>
      </header>
      {accountId !== null ? <Starter accountId={accountId} check={check} /> : (
        <div className="grid justify-items-start gap-md text-control">
          <p>Sign in to start a club.</p>
          {/* Plain link: /login is a document-only entrance. */}
          <a href={signInTo(CLUB_PAGE)} className={PRIMARY_LINK}>Sign in</a>
        </div>
      )}
    </div>
  );
}

/** Only a member of Terroir can start a club, and it is kinder to say so before they type. */
function Starter({ accountId, check }: { accountId: string; check: number }) {
  const { value, problem, read } = useClubsRead({ view: "mine" }, accountId, check);
  const router = useRouter();
  /** The next page says "Loading…" first, and is so short then that the browser would stay at the end of it. */
  const goOn = (clubId: string) => { window.scrollTo(0, 0); router.replace(clubHref(clubId)); };
  if (value) return <ClubForm accountId={accountId} opened={null} onSaved={({ clubId }, isHere) => { if (isHere()) goOn(clubId); }} backTo={CLUBS_HOME} />;
  return problem ? <ClubsProblem problem={problem} onRetry={() => void read()} /> : <p role="status" className="text-control text-ink-soft">Loading…</p>;
}

type Club = ClubsRead<"club">;
type Props = {
  clubId: string; accountId: string; reading: ClubsReading<"club">; /** As the form was opened. Null until it is read, and for somebody who can't change it. */ opened: Club | null;
  /** Opens the newest version. */ onNewest: () => void; onSaved: FormFrame<ClubChange>["onSaved"];
};

/** Changes the club that is open. */
export function EditClub({ clubId, reading: { value: club, problem, busy, read }, opened, accountId, onNewest, onSaved }: Props) {
  const href = clubHref(clubId), title = useRef<HTMLHeadingElement>(null);
  const [isNewest, setIsNewest] = useState(false), stop = opened && stopFor(club, opened, problem?.code), again = () => void read();
  return (
    <div className="grid gap-lg">
      <header>
        <h1 ref={title} tabIndex={-1} className="font-serif focus-ring">Change the club</h1>
        <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{isNewest && !stop ? "This is the newest version." : ""}</p>
      </header>
      {opened ? (
        <ClubForm
          key={opened.clubVersion} accountId={accountId} opened={opened} stop={stop} onRead={again}
          onNewest={() => { onNewest(); setIsNewest(true); title.current?.focus(); }} onSaved={onSaved} backTo={href}
        />
      ) : problem ? <ClubsProblem problem={problem} onRetry={again} /> : busy ? <p role="status" className="text-control text-ink-soft">Loading…</p> : (
        <div className="grid justify-items-start gap-md text-control">
          <p>You can’t change this club now.</p>
          <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>Back to the club</Link>
        </div>
      )}
    </div>
  );
}

/** Why the form can't be saved any more, by what the club is now, or by why it can't be read. */
function stopFor(club: Club | null, opened: Club, code: string | undefined): Stop | null {
  const copy = "so this can’t be saved. Copy what you want to keep";
  // Something about their account, perhaps. The answer to a save says that better, and it can be put right.
  if (!club && code !== "CLUBS_NOT_FOUND") return null;
  if (club?.closed) return { words: `This club is closed now, ${copy}.`, hasNewer: false };
  if (!club?.me?.can.includes("edit")) return { words: `You can’t change this club any more, ${copy}.`, hasNewer: false };
  return club.clubVersion === opened.clubVersion ? null : { words: `This club changed after you opened it, ${copy}, then open the newest version.`, hasNewer: true };
}
