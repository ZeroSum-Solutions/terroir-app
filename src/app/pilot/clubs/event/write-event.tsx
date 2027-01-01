"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { guarded } from "@/lib/pilot/guarded-link";

import { signInTo } from "../../people/people-api";
import { PRIMARY_LINK } from "../../setup/setup-api";
import type { Read } from "../clubs-api";
import { ClubsProblem } from "../clubs-reader";
import { clubHref } from "../clubs-words";
import { eventHref, planHref } from "../events-words";
import type { FormFrame, Stop } from "../sent-form";
import type { EventChange } from "../use-clubs-command";
import { useClubsRead, type ClubsReading } from "../use-clubs-read";
import { EventForm } from "./event-form";
import { WineList } from "./wine-list";

const Loading = () => <p role="status" className="text-control text-ink-soft">Loading…</p>;
const WayBack = ({ words, href, children }: { words: string; href: string; children: ReactNode }) => (
  <div className="grid justify-items-start gap-md text-control">
    <p>{words}</p>
    <Link href={href} onClick={guarded(href)} className={SECONDARY_LINK}>{children}</Link>
  </div>
);

/** A form for a new tasting of one club. */
export function PlanEvent({ clubId, accountId, check, onPlanned }: { clubId: string; accountId: string | null; check: number; onPlanned: (eventId: string) => void }) {
  return (
    <div className="grid gap-lg">
      <h1 tabIndex={-1} className="font-serif focus-ring">Plan a tasting</h1>
      {accountId !== null ? <Planner clubId={clubId} accountId={accountId} check={check} onPlanned={onPlanned} /> : (
        <div className="grid justify-items-start gap-md text-control">
          <p>Sign in to plan a tasting.</p>
          {/* Plain link: /login is a document-only entrance. */}
          <a href={signInTo(planHref(clubId))} className={PRIMARY_LINK}>Sign in</a>
        </div>
      )}
    </div>
  );
}

/** Only an organiser can, and it is kinder to say so before they type. */
function Planner({ clubId, accountId, check, onPlanned }: { clubId: string; accountId: string; check: number; onPlanned: (eventId: string) => void }) {
  const { value: club, problem, busy, read } = useClubsRead({ view: "club", clubId }, accountId, check), href = clubHref(clubId);
  const router = useRouter(), [opened, setOpened] = useState<Read<"club"> | null>(null);
  // Once it is open the form stays, with what was typed in it. If they can't plan one any more, the answer says so.
  if (opened === null && club?.me?.can.includes("edit")) setOpened(club);
  if (opened) {
    return (
      <div className="grid gap-lg">
        <p className="text-control text-ink-soft">For <bdi className="wrap-anywhere">{opened.name}</bdi>. You add the wines afterwards.</p>
        {/* The next page says "Loading…" first, and is so short then that the browser would stay at the end of it. */}
        <EventForm accountId={accountId} of={opened} backTo={href} onSaved={(saved, isHere) => { if (isHere() && "eventId" in saved) { onPlanned(saved.eventId); window.scrollTo(0, 0); router.replace(eventHref(saved.eventId)); } }} />
      </div>
    );
  }
  if (problem) return <ClubsProblem problem={problem} onRetry={() => void read()} />;
  return club && !busy ? <WayBack words={club.closed ? "This club is closed, so nobody can plan a tasting any more." : "Only an organiser of this club can plan a tasting."} href={href}>Back to the club</WayBack> : <Loading />;
}

type Props = {
  form: "edit" | "wines"; eventId: string; accountId: string; reading: ClubsReading<"event">; /** As the form was opened. Null until it is read, and for somebody who can't change it. */ opened: Read<"event"> | null;
  /** Opens the newest version. */ onNewest: () => void; onSaved: FormFrame<EventChange>["onSaved"];
};

/** Changes the tasting that is open, or its list of wines. */
export function EditEvent({ form, eventId, reading: { value: event, problem, busy, read }, opened, accountId, onNewest, onSaved }: Props) {
  const href = eventHref(eventId), isList = form === "wines", Form = isList ? WineList : EventForm, title = useRef<HTMLHeadingElement>(null);
  const [isNewest, setIsNewest] = useState(false), stop = opened && stopFor(event, opened, problem?.code, form), again = () => void read();
  return (
    <div className="grid gap-lg">
      <header>
        <h1 ref={title} tabIndex={-1} className="font-serif focus-ring">{isList ? "Change the wines" : "Change the tasting"}</h1>
        <p role="status" className="mt-sm text-control text-ink-soft empty:hidden">{isNewest && !stop ? `This is the newest ${isList ? "list" : "version"}.` : ""}</p>
      </header>
      {opened ? (
        <Form key={opened.eventVersion} accountId={accountId} of={opened} stop={stop} onRead={again} onNewest={() => { onNewest(); setIsNewest(true); title.current?.focus(); }} onSaved={onSaved} backTo={href} />
      ) : problem ? <ClubsProblem problem={problem} onRetry={again} /> : busy ? <Loading /> : <WayBack words="You can’t change this tasting now." href={href}>Back to the tasting</WayBack>}
    </div>
  );
}

/** Why the form can't be saved any more, by what the tasting is now, or by why it can't be read. */
function stopFor(event: Read<"event"> | null, opened: Read<"event">, code: string | undefined, form: Props["form"]): Stop | null {
  const isList = form === "wines", copy = isList ? "so the list can’t be saved" : "so this can’t be saved. Copy what you want to keep";
  // Something about their account, perhaps. The answer to a save says that better, and it can be put right.
  if (!event && code !== "EVENTS_NOT_FOUND") return null;
  if (event?.state === "cancelled") return { words: `This tasting is cancelled now, ${copy}.`, hasNewer: false };
  if (!event?.me?.can.includes(form)) return { words: `You can’t change this tasting any more, ${copy}.`, hasNewer: false };
  return event.eventVersion === opened.eventVersion ? null : { words: `This tasting changed after you opened it, ${copy}${isList ? "" : ", then open the newest version"}.`, hasNewer: true };
}
