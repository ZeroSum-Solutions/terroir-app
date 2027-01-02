"use client";

import { useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { INPUT } from "../setup/setup-api";
import { ASKED, ChatOrWait, Said } from "./enquiry-parts";
import { useFocusAt, useFocusKept } from "./focus";
import { LeftOver, useCleared, useUnsent } from "./held-words";
import { NOTE_MAX, tidyNote } from "./listing-check";
import { Loaded, Problem } from "./market-answers";
import { AppLink, RISK_NOTICE } from "./market-parts";
import { EMPTY, MyOffer, takesOffers, type Writing } from "./offers";
import type { Listing } from "./one-listing";
import { useMarketCommand, type MarketSender, type ReadAgain } from "./use-market-command";
import { useMarketRead } from "./use-market-read";

/** What a member can ask about somebody else's listing, or what they asked. */
export function Asking({ accountId, listing, check, onDone }: { accountId: string; listing: Listing; check: number; /** Reads the listing again. */ onDone: ReadAgain }) {
  // The answer names the question before the listing is read again, and also when that fails.
  const [sent, setSent] = useState<string | null>(null);
  const [wasAsked, setWasAsked] = useState(false);
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState<string | null>(null);
  const command = useMarketCommand(accountId);
  useCleared(() => { setTyped(""); command.forget(); });
  const words = tidyNote(typed);
  // It was asked from another page. Words that were typed for it stay until the person has seen that they can't be sent. But those whose answer got lost are the question itself, unless others were sent before them.
  const isLate = sent === null && listing.enquiryId !== null && !command.busy;
  const [wasKept, setKept] = useState(false);
  const isKept = isLate && (wasKept || (words !== null && !(command.doubt.ofThis && !command.doubt.ofEarlier && words === tried)));
  if (isKept !== wasKept) setKept(isKept);
  const enquiryId = listing.enquiryId ?? sent;
  if (enquiryId !== null && !isKept && !command.busy) return <Asked key={enquiryId} accountId={accountId} enquiryId={enquiryId} check={check} isNew={sent !== null} takesFocus={sent !== null || tried !== null || wasAsked} listing={listing} onDone={onDone} />;
  const letGo = () => { setTyped(""); setKept(false); };
  if (enquiryId === null && !takesOffers(listing)) {
    const isUnsure = command.busy || command.doubt.ofThis;
    return (
      <div className="grid gap-sm">
        <p role="status" className="text-control">This listing takes no questions now.</p>
        {words === null ? null : <LeftOver says={isUnsure ? "We don’t know if this was saved:" : "What you typed wasn’t sent:"} words={typed} isUnsure={isUnsure} onDrop={() => { letGo(); command.forget(); }} />}
      </div>
    );
  }
  return (
    <AskForm
      listingId={listing.listingId} command={command} isLate={isLate} typed={typed} onType={setTyped} isTried={words === tried} onTry={setTried} onStale={onDone}
      onSent={(id) => { setSent(id); letGo(); void onDone(); }} onAsked={() => { setWasAsked(true); letGo(); void onDone(); }}
    />
  );
}

function AskForm({ listingId, command: { send, busy, problem, doubt }, isLate, typed, onType, isTried, onTry, onStale, onSent, onAsked }: {
  listingId: string; command: MarketSender; /** It was asked already, from another page, so these words can't be sent any more. */ isLate: boolean; typed: string; onType: (typed: string) => void;
  /** These are the words that were sent last. */ isTried: boolean; onTry: (words: string) => void; onStale: ReadAgain; onSent: (enquiryId: string) => void; onAsked: () => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  useCleared(() => setWrong(null));
  const held = useUnsent({ words: typed.trim() === "" ? null : typed, isUnsure: doubt.ofThis && isTried, busy, leave: isLate ? "Look at what you asked, or clear this, before you leave this page." : "Send your question or clear it before you leave this page." });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const words = tidyNote(typed);
    const lacks = words === null ? "Write your question first." : words.length > NOTE_MAX ? `Shorten your question to ${NOTE_MAX} characters.` : null;
    setWrong(lacks);
    if (words === null || lacks) return field.current?.focus();
    onTry(words);
    const done = await send({ kind: "enquire", listingId, words }, onStale);
    if (done) onSent(done.enquiryId);
  }

  return (
    <form noValidate aria-labelledby={`${id}-title`} onSubmit={(event) => void submit(event)} className="grid justify-items-start gap-sm">
      <div>
        <h2 id={`${id}-title`} className="font-serif text-subheading font-bold"><label htmlFor={id}>Ask the seller</label></h2>
        <p id={`${id}-hint`} className="text-control text-ink-soft">The seller can read this. An answer comes in a chat with them, but not every seller answers. You can ask once about each listing, and make an offer after that.</p>
      </div>
      <textarea
        id={id} ref={field} name="words" rows={3} disabled={busy} value={typed} onChange={({ target }) => { onType(target.value); setWrong(null); }}
        aria-invalid={wrong ? true : undefined} aria-describedby={wrong ? `${id}-hint ${id}-wrong` : `${id}-hint`} className={`${INPUT} py-sm`}
      />
      {wrong ? <p id={`${id}-wrong`} className={RISK_NOTICE}>{wrong}</p> : null}
      {isLate ? <p role="alert" className={RISK_NOTICE}>You already asked about this listing, so this can’t be sent.</p> : problem ? <Problem problem={problem} /> : null}
      {held}
      {/* The words stay until the person has seen why they weren't sent. */}
      {isLate || problem?.code === "MARKET_ENQUIRED" ? <PressButton onClick={onAsked}>See what you asked</PressButton> : null}
      {isLate ? null : <PressButton type="submit" tone="primary" busy={busy}>{busy ? "Sending…" : problem?.code === "unknown" && isTried ? "Send again" : "Send"}</PressButton>}
    </form>
  );
}

const OPENS_NOT = "It can’t be opened now.";
/** The reader's own question about this listing, and what came of it. */
function Asked({ accountId, listing, enquiryId, check, isNew, takesFocus, onDone }: {
  accountId: string; listing: Listing; enquiryId: string; check: number; isNew: boolean; takesFocus: boolean; onDone: ReadAgain;
}) {
  const [writing, setWriting] = useState<Writing>("no"), [typed, setTyped] = useState(EMPTY);
  const found = useMarketRead({ view: "enquiry", id: enquiryId }, accountId, check), { body, problem, read } = found;
  const box = useRef<HTMLDivElement>(null), title = useRef<HTMLHeadingElement>(null);
  useFocusAt(title, takesFocus ? 1 : 0);
  useFocusKept(box);
  const both: ReadAgain = async (doubt) => { await Promise.all([read(), onDone(doubt)]); };
  // An offer that was begun stays when the question can't be read any more. Only its writer lets go of it.
  const [last, setLast] = useState(body);
  if (body !== null && body !== last) setLast(body);
  const enquiry = body ?? (writing === "yes" || typed.amount.trim() !== "" ? last : null);
  if (writing === "yes" && !takesOffers(listing)) setWriting("closed");
  if (writing === "closed" && takesOffers(listing)) setWriting("no");
  return (
    <div ref={box} tabIndex={-1} className="grid gap-xl focus-ring">
      <section aria-labelledby="asked" className="grid gap-sm">
        <h2 id="asked" ref={title} tabIndex={-1} className="font-serif text-subheading font-bold focus-ring">Your question</h2>
        {isNew ? <p role="status" className="text-control">Sent.</p> : null}
        <Loaded of={problem?.code === "MARKET_NOT_FOUND" ? { ...found, problem: { ...problem, words: OPENS_NOT } } : found} elsewhere={<AppLink href={ASKED}>See all your questions</AppLink>}>
          {({ chatId, ...asked }) => <div className="grid justify-items-start gap-sm"><Said enquiry={asked} /><ChatOrWait chatId={chatId} primary={writing !== "yes"} /></div>}
        </Loaded>
      </section>
      {enquiry ? <MyOffer accountId={accountId} listing={listing} enquiry={enquiry} writing={writing} onWriting={setWriting} typed={typed} onType={setTyped} onDone={both} /> : null}
    </div>
  );
}
