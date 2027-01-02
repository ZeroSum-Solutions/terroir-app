"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { LISTING_DAYS, sellerSteps } from "@/domains/pilot/market/port";

import { useFocusAt } from "./focus";
import { LeftOver, useCleared, useUnsent } from "./held-words";
import { useHistoryLines } from "./history-lines";
import { checkListing, inOrder, isSame, says, stillWrong, touchedBy, unsaidWords, UNTOUCHED, type ListingProblems, type ListingTyped, type Parts } from "./listing-check";
import { ListingFields } from "./listing-fields";
import { ListingSteps } from "./listing-steps";
import { Problem } from "./market-answers";
import { AppLink, bottlePage, MARKET, SoldBottle } from "./market-parts";
import { amountText, ownStateWords } from "./market-words";
import type { Listing } from "./one-listing";
import { useMarketCommand } from "./use-market-command";

type Own = NonNullable<Listing["own"]>;
type Saved = Pick<Listing, "listingVersion" | "expiresAt">;
/** Whether a listing holds what was saved: a save that changes nothing for readers keeps the version and starts the days again. */
const holds = (listing: Saved, saved: Saved) => listing.listingVersion > saved.listingVersion || (listing.listingVersion === saved.listingVersion && Date.parse(listing.expiresAt) >= Date.parse(saved.expiresAt));

const typedOf = ({ price, note, own }: Listing): ListingTyped => ({ amount: price ? amountText(price) : "", currency: price?.currency ?? "", note: note ?? "", historyIds: inOrder(own?.historyIds ?? []) });
/** The form as it stands, with what somebody touched in it since it was filled from this version of the listing. */
type Changing = { version: number; typed: ListingTyped; touched: Parts };
const filledFrom = (listing: Listing): Changing => ({ version: listing.listingVersion, typed: typedOf(listing), touched: UNTOUCHED });

/** What the seller sees of their own listing, and what they can do with it now. */
export function OwnListing({ accountId, listing, own, onDone }: { accountId: string; listing: Listing; own: Own; onDone: () => Promise<void> }) {
  const steps = sellerSteps(listing), canChange = steps.includes("change");
  const [form, setForm] = useState<Changing | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  // Forms that the listing closed, with something in them that it doesn't say. They go once it says that, and never by themselves.
  const [closed, setClosed] = useState<Changing[] | null>(null);
  const isUnsaid = (form: Changing) => unsaidWords(listing, form) !== null;
  if (closed?.some((form) => !isUnsaid(form))) setClosed(closed.filter(isUnsaid));
  const title = useRef<HTMLHeadingElement>(null);
  const [closings, setClosings] = useState(0);
  useFocusAt(title, closings);
  const close = () => { setForm(null); setClosings(closings + 1); };
  // The seller's yes on another page, a moderator or the bottle itself can end the changing under an open form.
  if (form && !canChange) {
    close();
    setClosed([...(closed ?? []), ...(isUnsaid(form) ? [form] : [])]);
  }

  // Until a read brings what was saved, the listing says nothing about it, so the page doesn't either.
  const isWaiting = saved !== null && !holds(listing, saved);
  const isSaved = isWaiting || (saved?.listingVersion === listing.listingVersion && listing.state === "open");
  const left = [...new Set(closed?.map((form) => unsaidWords(listing, form)))].filter((words) => words !== null).join("\n\n");
  const unsay = () => { setSaved(null); setClosed(left === "" ? null : closed); };
  return (
    <section aria-labelledby="own" className="grid justify-items-start gap-sm rounded-card bg-surface p-md">
      <h2 id="own" ref={title} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">Your listing</h2>
      <p role="status" className="text-control">
        {isSaved ? "Saved. " : closed && !canChange ? "It can’t be changed any more, so the form was closed. This page shows what is saved. " : ""}{isWaiting ? "" : ownStateWords(listing, own.outcome)}
      </p>
      {left ? <LeftOver says="What you typed isn’t in your listing:" words={left} onDrop={() => { setClosed(null); title.current?.focus(); }} /> : null}
      {form && canChange ? (
        <ChangeForm
          accountId={accountId} listing={listing} own={own} form={form} onType={(typed, isUnsure) => setForm({ ...form, typed, touched: touchedBy(form.touched, form.typed, typed, isUnsure ? null : listing) })} onClear={() => setForm(filledFrom(listing))} onStale={onDone}
          onClose={(done) => {
            close();
            setSaved(done);
            // What was dropped while this was on its way stays dropped.
            if (done) setClosed((now) => now && now.filter(({ typed }) => !isSame(typed, form.typed)));
            if (done && !holds(listing, done)) void onDone();
          }}
        />
      ) : (
        <ListingSteps accountId={accountId} listing={listing} accepted={own.acceptedOfferId} steps={steps} onStart={unsay} onDone={onDone} onTaken={() => title.current?.focus()}>
          {canChange && !isWaiting ? (
            <PressButton tone={listing.state === "expired" ? "primary" : "secondary"} onClick={() => { unsay(); setForm(filledFrom(listing)); }}>
              {listing.state === "expired" ? "List it again" : "Change it"}
            </PressButton>
          ) : null}
          {own.outcome === "taken_down" && !listing.bottleGone ? <AppLink href={`${MARKET}?bottle=${own.bottleId}`}>List the bottle again</AppLink> : null}
          <SoldBottle own={own} bottleGone={listing.bottleGone} />
        </ListingSteps>
      )}
    </section>
  );
}

function ChangeForm({ accountId, listing, own, form: { version, typed, touched }, onType, onClear, onStale, onClose }: {
  accountId: string; listing: Listing; own: Own; form: Changing; onType: (typed: ListingTyped, /** A save is in doubt. */ isUnsure: boolean) => void; onClear: () => void; /** Reads the listing again, so what is saved now stands above the form. */ onStale: () => Promise<void>;
  /** With what was saved, or null after a Cancel. */ onClose: (saved: Saved | null) => void;
}) {
  const { listingId, listingVersion, expiresAt, state } = listing;
  const form = useRef<HTMLFormElement>(null), title = useRef<HTMLHeadingElement>(null);
  const [problems, setProblems] = useState<ListingProblems>({});
  // `expiresAt`: as the page showed it before the first try that is still in doubt.
  const [tried, setTried] = useState<{ typed: ListingTyped; expiresAt: string } | null>(null);
  const { send, busy, problem, doubt, isUnsure, know, forget } = useMarketCommand(accountId);
  const isTried = isSame(typed, tried?.typed ?? null);
  const lines = useHistoryLines(own.bottleId, accountId);
  const held = useUnsent({ words: unsaidWords(listing, { typed, touched }), isUnsure: doubt.ofThis && isTried, busy, leave: "Save this or cancel it before you leave this page." });
  useCleared(() => { onClear(); setProblems({}); forget(); });
  useEffect(() => { title.current?.focus(); }, []);
  // The answer got lost, but the page shows by now that it was saved: every save starts the days again, and a corrected year doesn't. What was typed since then isn't saved, so the form stays for that.
  const isSaved = tried !== null && expiresAt !== tried.expiresAt && (doubt.ofThis ? says(listing, tried.typed) : doubt.ofEarlier);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it shows
  useEffect(() => { if (isSaved && isTried && doubt.ofThis) onClose({ listingVersion, expiresAt }); else if (isSaved) know(); }, [isSaved]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const checked = checkListing(typed);
    setProblems("problems" in checked ? checked.problems : {});
    if ("problems" in checked) {
      form.current?.querySelector<HTMLElement>(`[name="${Object.keys(checked.problems)[0]}"]`)?.focus();
      return;
    }
    setTried({ typed, expiresAt: isUnsure && tried ? tried.expiresAt : expiresAt });
    // The version on screen: the form says so when that isn't the one it was filled from.
    const done = await send({ kind: "change_listing", listingId, seenVersion: listingVersion, ...checked }, async () => { void lines.read(); await onStale(); });
    if (done) onClose(done);
  }

  return (
    <form ref={form} noValidate aria-labelledby="change" onSubmit={(event) => void submit(event)} className="grid w-full gap-lg">
      <h3 id="change" ref={title} tabIndex={-1} className="text-body-lg font-semibold focus-ring">{state === "expired" ? "List it again" : "Change your listing"}</h3>
      <ListingFields bottleId={own.bottleId} lines={lines} typed={typed} problems={problems} disabled={busy} onType={(now) => { onType(now, isUnsure); setProblems(stillWrong(problems, typed, now)); }} />
      <div className="grid justify-items-start gap-sm">
        <p className="text-control">Saving shows it for {LISTING_DAYS} days from now, with the wine’s page that the bottle is linked to now. If members then read anything new, offers that wait are closed.</p>
        {listingVersion !== version && (isUnsure || problem?.code !== "MARKET_LISTING_CHANGED") ? <p role="status" className="text-control font-semibold">This listing was changed after you opened this form. Saving replaces what is saved now: its price and note stand above, and the history it shows stands further down this page.</p> : null}
        {problem ? <Problem problem={problem} settle={problem.code === "MARKET_WINE_NEEDED" ? { href: bottlePage(own.bottleId), words: "Open the bottle" } : undefined} /> : null}
        {held}
        <div className="flex flex-wrap gap-sm">
          <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Saving…" : problem?.code === "unknown" && isTried ? "Send again" : "Save"}</PressButton>
          <PressButton disabled={busy} onClick={() => onClose(null)}>Cancel</PressButton>
        </div>
      </div>
    </form>
  );
}
