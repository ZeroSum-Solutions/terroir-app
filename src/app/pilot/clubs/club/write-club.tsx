"use client";

import { useRouter } from "next/navigation";

import { signInTo } from "../../people/people-api";
import { PRIMARY_LINK } from "../../setup/setup-api";
import { ClubsProblem } from "../clubs-reader";
import { CLUB_PAGE, clubHref, CLUBS_HOME } from "../clubs-words";
import { useClubsRead } from "../use-clubs-read";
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
