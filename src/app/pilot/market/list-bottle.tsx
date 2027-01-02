"use client";

import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { LISTING_DAYS, MARKET_TERMS, marketQuerySchema, type MarketRead } from "@/domains/pilot/market/port";

import { PRIMARY_LINK } from "../setup/setup-api";
import { CHOOSE } from "./choose-bottle";
import { useFocusAt } from "./focus";
import { LeftOver, useCleared, useUnsent } from "./held-words";
import { useHistoryLines } from "./history-lines";
import { checkListing, isSame, NOTHING, stillWrong, typedWords, type ListingProblems, type ListingTyped } from "./listing-check";
import { ListingFields } from "./listing-fields";
import { Loaded, NotRead, Problem } from "./market-answers";
import { AppLink, BesideLink, bottlePage, COLLECTION, listingPage, MARKET, WineHead } from "./market-parts";
import { dayWords } from "./market-words";
import { SignedInOnly } from "./signed-in-only";
import { useMarketCommand, type MarketSender } from "./use-market-command";
import { useMarketRead } from "./use-market-read";

type Bottle = MarketRead<"bottle">;
type Listed = { listingId: string; expiresAt: string; replayed: boolean };
/** What was sent last, and for which wine. */
type Tried = { typed: ListingTyped; wine: NonNullable<ReturnType<typeof idsOf>> };

/** Where the owner of a sealed bottle offers it to the other members. */
export function ListBottle({ bottleId }: { bottleId: string }) {
  if (!marketQuerySchema.safeParse({ view: "bottle", id: bottleId }).success) {
    return <div className="grid justify-items-start gap-md"><p className="text-body-lg">Choose a sealed bottle from your collection to list it.</p><AppLink primary href={CHOOSE}>Choose a bottle</AppLink></div>;
  }
  return (
    <SignedInOnly hasFields why="Sign in to list a bottle from your collection.">
      {(accountId, check) => <Start key={bottleId} accountId={accountId} bottleId={bottleId} check={check} />}
    </SignedInOnly>
  );
}

function Start({ accountId, bottleId, check }: { accountId: string; bottleId: string; check: number }) {
  const found = useMarketRead({ view: "bottle", id: bottleId }, accountId, check), { read } = found;
  // `again`: the words for another listing, if this one may be over already.
  const [listed, setListed] = useState<{ answer: Listed; again: ListingTyped; before: Bottle | null; check: number } | null>(null);
  /** What was listed here and is over by now. */
  const [ended, setEnded] = useState<string | null>(null);
  // Not in the form, which goes when the bottle first needs a wine page and comes back after that, maybe with another wine.
  const command = useMarketCommand(accountId);
  const [typed, setTyped] = useState(NOTHING), [tried, setTried] = useState<Tried | null>(null), isTried = isSame(typed, tried?.typed ?? null);
  const [wasSent, setSent] = useState(false);
  const now = { body: found.body, check, typed }, latest = useRef(now);
  useEffect(() => { latest.current = now; });
  const drop = () => { setTyped(NOTHING); setListed((last) => last && { ...last, again: NOTHING }); command.forget(); };
  useCleared(drop);
  const readAgain = async () => { setSent(true); await read(); };
  const onListed = (answer: Listed) => {
    const { typed: again, body: before, check } = latest.current;
    setListed({ answer, again: answer.replayed ? again : NOTHING, before, check });
    setTyped(NOTHING);
    void readAgain();
  };
  // From another page or device. What is typed after that is about another listing.
  if (listed && found.body && listed.before !== found.body && found.body.listingId !== listed.answer.listingId) {
    setListed(null);
    setEnded(listed.answer.listingId);
    if (found.body.state === "ready") setTyped(listed.again);
  }
  if (listed && found.body === null) {
    return (
      <div className="grid gap-xl">
        <Done listed={listed.answer} isUnread isNew={listed.check === check} />
        {found.problem && found.problem.code !== "unknown" ? <NotRead isPart problem={found.problem} elsewhere={<></>} onRetry={() => void read()} /> : null}
      </div>
    );
  }
  // The answer says enough until a read has said how the listing stands, so nobody is told that what they see is old.
  const isUnread = listed !== null && listed.before === found.body;
  return (
    <Loaded of={isUnread ? { ...found, problem: null } : found}>
      {(bottle) => {
        if (listed) return <Done listed={listed.answer} isUnread={isUnread} isNew={listed.check === check} />;
        // A form that is being sent stays for its answer.
        if (bottle.state !== "ready" && !command.busy) {
          const { ofThis, ofEarlier } = command.doubt, isUnsure = ofThis && isTried;
          // With two tries in doubt nobody can tell which of them was saved.
          const isOurs = bottle.state === "listed" && isUnsure && !ofEarlier;
          return <Blocked bottle={bottle} takesFocus={wasSent} isOurs={isOurs} isUnsure={isUnsure} words={isOurs ? null : typedWords(typed)} onDrop={drop} />;
        }
        return (
          <div className="grid gap-xl">
            {ended ? <Ended listingId={ended} /> : null}
            <ListingForm accountId={accountId} bottle={bottle} command={command} typed={typed} tried={isTried ? tried : null} onType={setTyped} onTry={setTried} onReadAgain={readAgain} onListed={onListed} onDrop={drop} />
          </div>
        );
      }}
    </Loaded>
  );
}

/** What this page listed is over by now, from another page or device. */
function Ended({ listingId }: { listingId: string }) {
  const words = useRef<HTMLParagraphElement>(null);
  useFocusAt(words, 1);
  return (
    <div className="grid justify-items-start gap-sm">
      <p ref={words} tabIndex={-1} className="text-body-lg focus-ring">You listed this bottle here, and that listing has ended. To sell it here, you need a new one.</p>
      <AppLink href={listingPage(listingId)}>See that listing</AppLink>
    </div>
  );
}

/** Why this bottle can't be listed now, and where to go on. */
function Blocked({ bottle: { state, bottleId, listingId, wine, sizeMl }, takesFocus, isOurs, words, isUnsure, onDrop }: {
  bottle: Bottle; /** It took the place of the form that was sent. */ takesFocus: boolean; /** That form was saved after all, as far as anybody can tell. */ isOurs: boolean;
  /** What was typed in it and is still held. */ words: string | null; /** It was sent, and no clear answer came. */ isUnsure: boolean; onDrop: () => void;
}) {
  const place = useRef<HTMLParagraphElement>(null);
  useFocusAt(place, takesFocus ? 1 : 0);
  const mine = <AppLink key="mine" href={`${MARKET}?show=mine`}>See all your listings</AppLink>;
  const [why, link] = state === "listed" && listingId ? [isOurs ? "Your bottle is listed. We didn’t get a clear answer before, so look at the listing to see what it says." : "You already have a listing for this bottle.",
    <Fragment key="on"><AppLink primary href={listingPage(listingId)}>See the listing</AppLink>{mine}</Fragment>]
    : state === "wine_needed" ? ["This bottle isn’t linked to a wine page that we can show. Link it to one first, then come back to list it.",
      words ? <BesideLink key="on" look={PRIMARY_LINK} href={bottlePage(bottleId)}>Open the bottle</BesideLink> : <AppLink key="on" primary href={bottlePage(bottleId)}>Open the bottle</AppLink>]
      : ["This bottle was opened or taken out of your collection, so it can’t be listed.", <AppLink key="on" href={bottlePage(bottleId)}>Open the bottle</AppLink>];
  return (
    <div className="grid justify-items-start gap-md">
      {wine ? <WineHead wine={wine} sizeMl={sizeMl} /> : null}
      <p ref={place} tabIndex={-1} className="text-body-lg focus-ring">{why}</p>
      {words ? <LeftOver says={isUnsure ? "We don’t know if this was saved:" : "What you typed is still here, and it wasn’t saved:"} words={words} isUnsure={isUnsure} onDrop={() => { onDrop(); place.current?.focus(); }} /> : null}
      <div className="flex flex-wrap gap-sm">{link}{isUnsure && state !== "listed" ? mine : null}<AppLink href={COLLECTION}>Go to your collection</AppLink></div>
    </div>
  );
}

const idsOf = (wine: Bottle["wine"]) => wine && { wineId: wine.wineId, editionId: wine.editionId };
function ListingForm({ accountId, bottle: { bottleId, wine, sizeMl, vintageMissing }, command: { send, busy, problem, doubt, isUnsure, forget }, typed, tried, onType, onTry, onListed, onReadAgain, onDrop }: {
  accountId: string; bottle: Bottle; command: MarketSender; typed: ListingTyped; /** What was sent last, if the same still stands here. */ tried: Tried | null; onType: (typed: ListingTyped) => void; onTry: (tried: Tried) => void;
  onListed: (listed: Listed) => void; /** Reads the bottle again: it may not be what it was when the page was opened. */ onReadAgain: () => Promise<void>; onDrop: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [problems, setProblems] = useState<ListingProblems>({});
  // The wine that the person lists. Another one takes its place only when they say that they looked at it.
  const [seen, setSeen] = useState(wine);
  // The same try once more goes out as it was: its key gives the first answer, or a no when the wine is another one now.
  const again = doubt.ofThis ? tried : null, isNews = again === null && !isSame(idsOf(seen), idsOf(wine));
  const lines = useHistoryLines(bottleId, accountId);
  useCleared(() => { onDrop(); setProblems({}); });
  const held = useUnsent({ words: typedWords(typed), isUnsure: again !== null, busy, leave: "List the bottle or empty the form before you leave this page." });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isNews) {
      if (!isUnsure) forget();
      return setSeen(wine);
    }
    const checked = checkListing(typed);
    setProblems("problems" in checked ? checked.problems : {});
    if ("problems" in checked) {
      const first = Object.keys(checked.problems)[0];
      form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    const listing = again ? again.wine : idsOf(seen);
    if (listing === null) return void onReadAgain();
    onTry({ typed, wine: listing });
    const listed = await send({ kind: "create_listing", bottleId, wine: listing, ...checked }, async () => { void lines.read(); await onReadAgain(); });
    if (listed) onListed(listed);
  }

  return (
    <form ref={form} noValidate aria-label="List a bottle" onSubmit={(event) => void submit(event)} className="grid gap-xl">
      <div className="grid justify-items-start gap-sm">
        {wine ? <WineHead wine={wine} sizeMl={sizeMl} /> : null}
        {vintageMissing && wine ? (
          <>
            <p className="text-control">This wine’s page doesn’t have the vintage of your bottle yet, so the listing would show none. Add it there first if you can.</p>
            <BesideLink href={`/pilot/wines?id=${wine.wineId}`}>Open the wine’s page</BesideLink>
          </>
        ) : null}
      </div>
      <ListingFields bottleId={bottleId} lines={lines} typed={typed} problems={problems} disabled={busy} onType={(now) => { onType(now); setProblems(stillWrong(problems, typed, now)); }} />
      <div className="grid justify-items-start gap-sm">
        <h2 className="font-serif text-subheading font-bold">Before you list it</h2>
        <p className="text-control">Every member can see the listing for {LISTING_DAYS} days, with your name on it. {typed.historyIds.length === 0 ? "It shows no history of the bottle and says so." : "It shows what you ticked of its history."} You can take it down at any time, and change it until you accept an offer.</p>
        <p className="text-control">{MARKET_TERMS.words}</p>
        {isNews ? <p role="status" className="text-control font-semibold">This bottle is linked to another wine or vintage than when you started. Look at it above before you list it.</p> : null}
        {problem ? <Problem problem={problem} /> : null}
        {held}
        <div className="flex flex-wrap gap-sm">
          <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Listing…" : isNews ? "I’ve looked at it again" : problem?.code === "unknown" && tried ? "Send again" : "List this bottle"}</PressButton>
          <AppLink href={COLLECTION}>Go to your collection</AppLink>
        </div>
      </div>
    </form>
  );
}

function Done({ listed: { listingId, expiresAt, replayed }, isUnread, isNew }: { listed: Listed; /** Nothing has been read since. */ isUnread: boolean; /** The person hasn't been away since. */ isNew: boolean }) {
  // The answer to an earlier try, or a return to the page: the listing may have moved on since.
  const title = useRef<HTMLHeadingElement>(null);
  useFocusAt(title, 1);
  return (
    <div className="grid justify-items-start gap-md">
      <h2 ref={title} tabIndex={-1} className="font-serif text-heading-sm font-bold focus-ring">{replayed && isUnread ? "Your bottle was listed" : "Your bottle is listed"}</h2>
      <p className="text-body-lg">{!replayed && isNew ? `Members can see it until ${dayWords(expiresAt)}. Look under “Your listings” to see who asked.` : `${replayed ? "Your first try was saved. " : ""}The listing shows how it stands now.`}</p>
      <div className="flex flex-wrap gap-sm">
        <AppLink primary href={listingPage(listingId)}>See the listing</AppLink>
        <AppLink href={COLLECTION}>Go to your collection</AppLink>
      </div>
    </div>
  );
}
