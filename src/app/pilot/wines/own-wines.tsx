"use client";

import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { wineWords, type WinesRead } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { confirmAccount, recheckAccount, sessionCount } from "@/lib/pilot/page-account";
import { focusIsFree } from "../people/use-focus-trail";
import { mayPass } from "../setup/held-screen";
import { CARD, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { announceLinkChange } from "./use-link-changes";
import { isFinal, NOT_READY, readMine, sendLink, type LinkCommand } from "./wines-api";

type OwnWine = WinesRead<"mine">["wines"][number];
/** `check` is the check of who is here that this is asked for, and `version` grows after each command. */
type Asked = { check: number; version: number };
type Said = { tone: "ok" | "risk"; text: string; kind: LinkCommand["kind"] };
/** One package has a row for each venue. */
const keyOf = ({ owner, packageId }: OwnWine) => `${owner.tenantId} ${owner.venueId} ${packageId}`;
/** A second choice, and what is seldom wanted. */
const QUIET = "inline-flex min-h-11 min-w-11 items-center text-control font-medium underline underline-offset-2 focus-ring disabled:text-ink-disabled";
const DONE = { link: "Linked. Only people who can already see that wine see the link.", unlink: "The link is gone. The wine itself hasn't changed." };

/** The reader's own wines that are linked to the page `id`, or with null those that they may link. It reads again when `check` or `version` changes. */
function useMine(id: string | null, { check, version }: Asked) {
  const stamp = `${check} ${version}`;
  const [read, setRead] = useState<{ check: number; stamp: string; wines: OwnWine[]; next: string | null } | null>(null);
  // What was read before the latest check of who is here is not shown: a restaurant may have ended their access since.
  const list = read?.check === check ? read : null;
  const [failed, setFailed] = useState<{ stamp: string; refused: Refused } | null>(null);
  const refused = failed?.stamp === stamp ? failed.refused : null;
  /** Where the next read starts. Another stamp starts from the top. */
  const [place, setPlace] = useState<{ stamp: string; cursor: string | null; again: number }>({ stamp, cursor: null, again: 0 });
  const cursor = place.stamp === stamp ? place.cursor : null, again = place.again;
  const askedWho = useRef(false);
  useEffect(() => {
    const controller = new AbortController(), started = sessionCount();
    void readMine(id, cursor, controller.signal).then((sent) => {
      // As in `WineClient`: an answer for another session, or for someone else than the page was read for, is never shown.
      if (controller.signal.aborted || started !== sessionCount()) return;
      if (sent.ok && sent.data.accountId !== null && !confirmAccount(sent.data.accountId)) return;
      setFailed(sent.ok ? null : { stamp, refused: sent });
      if (sent.ok) {
        askedWho.current = false;
        const { wines, next } = sent.data.body;
        // A link made meanwhile can move a row, so one that is here already is not added twice.
        setRead((before) => {
          const kept = cursor === null || before?.stamp !== stamp ? [] : before.wines, had = new Set(kept.map(keyOf));
          return { check, stamp, wines: [...kept, ...wines.filter((wine) => !had.has(keyOf(wine)))], next };
        });
      } else if (!mayPass(sent)) {
        setRead(null);
        // The page around finds out who is here now, and changes by itself. Once: when it is the same person, this says why.
        if (sent.status === 401 && !askedWho.current) { askedWho.current = true; recheckAccount(); }
      }
    });
    return () => controller.abort();
  }, [id, cursor, again, check, stamp]);
  // Without a list there is nothing to go on from: the server refuses to start after a wine that the reader can't see any more.
  const retry = () => setPlace((before) => ({ stamp, cursor: list ? cursor : null, again: before.again + 1 }));
  useRetryOnReconnect(refused !== null && mayPass(refused), retry);
  /** Whether the list is what is stored now, as far as this page knows. */
  const current = list?.stamp === stamp;
  /** A wine that this page itself took off the list, before the list is read again. */
  const drop = (key: string) => setRead((before) => before && { ...before, wines: before.wines.filter((wine) => keyOf(wine) !== key) });
  return { list, current, refused, retry, drop, more: () => setPlace((before) => ({ ...before, stamp, cursor: list?.next ?? null })) };
}

/** The reader's own bottles of this wine, and a way to say that another of theirs is this wine: the next move until one is linked. The server decides what they may see and link. */
export function OwnWines({ wineId, accountId, check }: { wineId: string; accountId: string; check: number }) {
  const [version, setVersion] = useState(0), [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<Said | null>(null);
  const sending = useRef(false), here = useRef(true), line = useRef<HTMLParagraphElement>(null), leaving = useRef(false);
  const asked = { check, version }, linked = useMine(wineId, asked), title = useId();
  // The button waits for the list, and is drawn anew when its tone changes: fading from white to red, its words can't be read.
  const none = linked.current && linked.list?.wines.length === 0, next = none ? "primary" : "secondary";
  // The row that was pressed goes away or is switched off, and the focus with it. Someone who has gone on elsewhere keeps theirs.
  // A tap on a phone moves no focus: it is still on the heading of the choice that the press was in, or on a row.
  useEffect(() => { if (said && (focusIsFree() || document.activeElement!.matches(said.kind === "link" ? ":disabled, h3, li" : ":disabled, li"))) line.current?.focus(); }, [said]);
  // Where there is no button yet to go back to, the focus stays where the person goes next.
  useEffect(() => { if (!choosing) leaving.current = false; }, [choosing]);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  async function send(kind: LinkCommand["kind"], wine: OwnWine) {
    // A second press can come before the buttons are drawn as busy.
    if (sending.current) return;
    sending.current = true;
    setBusy(keyOf(wine)); setSaid(null);
    const sent = await sendLink(accountId, { kind, owner: wine.owner, packageId: wine.packageId, wineId });
    sending.current = false;
    if (!here.current) return;
    setBusy(null);
    if (!sent.ok && (sent.code === ACCOUNT_CHANGED || sent.status === 401)) recheckAccount();
    // The choice may have been opened while a link was being taken back.
    if (sent.ok && kind === "link") setChoosing(false);
    if (sent.ok && kind === "unlink") linked.drop(keyOf(wine));
    setSaid(sent.ok ? { tone: "ok", text: DONE[kind], kind } : { tone: "risk", text: sent.message, kind });
    // Also after a refusal or no answer: the list and the other parts of the page then show what is stored.
    setVersion((value) => value + 1);
    announceLinkChange();
  }

  return (
    <section className={CARD} aria-labelledby={title}>
      <h2 id={title} className="font-serif text-subheading">Your wines on this page</h2>
      {said ? <p ref={line} tabIndex={-1} role={said.tone === "ok" ? "status" : "alert"} className={`mt-sm rounded-md px-sm py-xs text-control outline-none ${said.tone === "ok" ? "bg-ready-wash text-ready-ink" : "bg-risk-wash text-risk-ink"}`}>{said.text}</p> : null}
      <Wines mine={linked} empty="None of your wines is linked to this page." busy={busy} act="Remove link" quiet onAct={(wine) => void send("unlink", wine)} />
      {linked.refused && isFinal(linked.refused) ? null : choosing ? (
        <div className="mt-lg border-t border-rule pt-md">
          <div className="flex flex-wrap items-center justify-between gap-x-md">
            <h3 ref={takeFocus} tabIndex={-1} className="text-control font-semibold outline-none">Which of your wines is this?</h3>
            <button type="button" className={QUIET} onClick={() => { leaving.current = true; setChoosing(false); }}>Not now</button>
          </div>
          <p className="mt-xs text-body-sm text-ink-soft">A link counts for every size and every place where the same cellar or restaurant has that wine. It goes by the vintage recorded with it.</p>
          <Choices asked={asked} busy={busy} onAct={(wine) => void send("link", wine)} />
        </div>
      ) : linked.list || linked.refused ? (
        <div ref={(part) => { if (part && leaving.current) { leaving.current = false; if (focusIsFree()) part.querySelector("button")?.focus(); } }}>
          <PressButton key={next} tone={next} className="mt-md" onClick={() => { setSaid(null); setChoosing(true); }}>{linked.list && !none ? "Link another wine" : "Link one of your wines"}</PressButton>
        </div>
      ) : null}
    </section>
  );
}

/** The button that opened the choice is gone, so its heading takes over. */
const takeFocus = (heading: HTMLElement | null) => heading?.focus();

/** Nothing here is chosen by its name: two wines can share one, so the person says which it is. */
function Choices({ asked, busy, onAct }: { asked: Asked; busy: string | null; onAct: (wine: OwnWine) => void }) {
  return <Wines mine={useMine(null, asked)} empty="You have no other wine that can be linked." busy={busy} act="This one" onAct={onAct} />;
}

function Wines({ mine: { list, current, refused, retry, more }, empty, busy, act, quiet = false, onAct }: {
  mine: ReturnType<typeof useMine>; empty: string; busy: string | null; act: string; quiet?: boolean; onAct: (wine: OwnWine) => void;
}) {
  // Rows from before a press that can't be read again may be wrong now. While that read is under way they can't be pressed.
  const shown = current || !refused ? list : null;
  const part = useRef<HTMLDivElement>(null), pressed = useRef<{ list: typeof list; row: number } | null>(null);
  /** The pressed button goes away, or is below the new rows, so the first of those takes over. After no answer, "Try again" does. */
  const press = (act: () => void) => { pressed.current = { list, row: shown?.wines.length ?? 0 }; act(); };
  useEffect(() => {
    const was = pressed.current;
    if (!was || (list === was.list && !refused)) return;
    const button = part.current?.querySelector<HTMLElement>(":scope > [data-reads]"), rows = part.current?.querySelectorAll("li") ?? [];
    if (!refused) pressed.current = null;
    // Someone who has gone on to the other list keeps their focus.
    if (focusIsFree() || document.activeElement === button) (refused ? button : rows[was.row] ?? rows[rows.length - 1])?.focus();
  }, [list, refused]);
  return (
    <div ref={part} className="mt-md grid justify-items-start gap-sm">
      {shown && shown.wines.length > 0 ? (
        <ul className="w-full divide-y divide-rule">
          {shown.wines.map((wine) => {
            const words = wineWords(wine), key = keyOf(wine), place = wine.venueName ?? "Your own cellar";
            const attributes = { "aria-label": `${act}: ${words}, ${place}, ${wine.volumeMl} ml`, disabled: busy !== null || !current, onClick: () => onAct(wine) };
            return (
              <li key={key} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-sm py-sm focus-ring">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="font-medium wrap-anywhere">{words}</p>
                  <p className="text-body-sm text-ink-soft wrap-anywhere">{place}, {wine.volumeMl} ml</p>
                </div>
                {!wine.canLink ? null : quiet ? <button type="button" aria-busy={busy === key || undefined} className={QUIET} {...attributes}>{act}</button>
                  : <PressButton size="sm" busy={busy === key} {...attributes}>{act}</PressButton>}
              </li>
            );
          })}
        </ul>
      ) : shown && current ? <p className="text-control text-ink-soft">{empty}</p> : refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p>}
      {refused ? (
        <>
          <p role={refused.code === NOT_READY ? undefined : "alert"} className="text-control text-ink-soft">{refused.message}</p>
          {isFinal(refused) ? null : <PressButton size="sm" data-reads onClick={() => press(retry)}>Try again</PressButton>}
        </>
      ) : shown?.next ? <PressButton size="sm" data-reads disabled={busy !== null || !current} onClick={() => press(more)}>Show more</PressButton> : null}
    </div>
  );
}
