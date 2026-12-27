"use client";

import { useEffect, useId, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { wineWords, type WinesRead } from "@/domains/pilot/wines/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { confirmAccount, recheckAccount, sessionCount } from "@/lib/pilot/page-account";
import { mayPass } from "../setup/held-screen";
import { CARD, type Refused } from "../setup/setup-api";
import { useRetryOnReconnect } from "../shell/connection-notice";
import { NOT_READY, readMine, sendLink, type LinkCommand } from "./wines-api";

type OwnWine = WinesRead<"mine">["wines"][number];
type Said = { tone: "ok" | "risk"; text: string };
/** One package has a row for each venue. */
const keyOf = ({ owner, packageId }: OwnWine) => `${owner.tenantId} ${owner.venueId} ${packageId}`;
/** A second choice, and what is seldom wanted. */
const QUIET = "inline-flex min-h-11 min-w-11 items-center text-control font-medium underline underline-offset-2 focus-ring disabled:text-ink-disabled";
const DONE = { link: "Linked. Only people who can already see that wine see the link.", unlink: "The link is gone. The wine itself hasn't changed." };

/** The reader's own wines that are linked to the page `id`, or with null those that they may link. It reads again when `stamp` changes. */
function useMine(id: string | null, stamp: string) {
  const [list, setList] = useState<{ wines: OwnWine[]; next: string | null } | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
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
      setRefused(sent.ok ? null : sent);
      if (sent.ok) {
        askedWho.current = false;
        const { wines, next } = sent.data.body;
        // A link made meanwhile can move a row, so one that is here already is not added twice.
        setList((before) => {
          const kept = cursor === null || !before ? [] : before.wines, had = new Set(kept.map(keyOf));
          return { wines: [...kept, ...wines.filter((wine) => !had.has(keyOf(wine)))], next };
        });
      } else if (!mayPass(sent)) {
        setList(null);
        // The page around finds out who is here now, and changes by itself. Once: when it is the same person, this says why.
        if (sent.status === 401 && !askedWho.current) { askedWho.current = true; recheckAccount(); }
      }
    });
    return () => controller.abort();
  }, [id, cursor, again, stamp]);
  const retry = () => setPlace((before) => ({ stamp, cursor, again: before.again + 1 }));
  useRetryOnReconnect(refused !== null && mayPass(refused), retry);
  return { list, refused, retry, more: () => setPlace((before) => ({ ...before, stamp, cursor: list?.next ?? null })) };
}

/** The reader's own bottles of this wine, and a way to say that another of theirs is this wine: the next move until one is linked. The server decides what they may see and link. */
export function OwnWines({ wineId, accountId, check }: { wineId: string; accountId: string; check: number }) {
  const [version, setVersion] = useState(0), [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null), [said, setSaid] = useState<Said | null>(null);
  const sending = useRef(false), here = useRef(true), line = useRef<HTMLParagraphElement>(null);
  const stamp = `${check} ${version}`, linked = useMine(wineId, stamp), title = useId();
  // The button waits for the list, and is drawn anew when its tone changes: fading from white to red, its words can't be read.
  const next = linked.list?.wines.length === 0 ? "primary" : "secondary";
  // The row that was pressed goes away with an answer, and the focus with it.
  useEffect(() => { if (said) line.current?.focus({ preventScroll: true }); }, [said]);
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
    if (sent.ok) setChoosing(false);
    setSaid(sent.ok ? { tone: "ok", text: DONE[kind] } : { tone: "risk", text: sent.message });
    // Also after a refusal or no answer: the list then shows what is stored.
    setVersion((value) => value + 1);
  }

  return (
    <section className={CARD} aria-labelledby={title}>
      <h2 id={title} className="font-serif text-subheading">Your wines on this page</h2>
      <p ref={line} tabIndex={-1} role={said?.tone === "risk" ? "alert" : "status"} className={said ? `mt-sm rounded-md px-sm py-xs text-control outline-none ${said.tone === "ok" ? "bg-ready-wash text-ready-ink" : "bg-risk-wash text-risk-ink"}` : "sr-only"}>{said?.text}</p>
      <Wines mine={linked} empty="None of your wines is linked to this page." busy={busy} act="Remove link" quiet onAct={(wine) => void send("unlink", wine)} />
      {linked.refused?.code === NOT_READY ? null : choosing ? (
        <div className="mt-lg border-t border-rule pt-md">
          <h3 className="text-control font-semibold">Which of your wines is this?</h3>
          <Choices stamp={stamp} busy={busy} onAct={(wine) => void send("link", wine)} />
          <button type="button" className={`mt-md ${QUIET}`} onClick={() => setChoosing(false)}>Not now</button>
        </div>
      ) : linked.list || linked.refused ? <PressButton key={next} tone={next} className="mt-md" onClick={() => { setSaid(null); setChoosing(true); }}>{linked.list?.wines.length ? "Link another wine" : "Link one of your wines"}</PressButton> : null}
    </section>
  );
}

/** Nothing here is chosen by its name: two wines can share one, so the person says which it is. */
function Choices({ stamp, busy, onAct }: { stamp: string; busy: string | null; onAct: (wine: OwnWine) => void }) {
  return <Wines mine={useMine(null, stamp)} empty="You have no other wine that can be linked." busy={busy} act="This one" onAct={onAct} />;
}

function Wines({ mine: { list, refused, retry, more }, empty, busy, act, quiet = false, onAct }: {
  mine: ReturnType<typeof useMine>; empty: string; busy: string | null; act: string; quiet?: boolean; onAct: (wine: OwnWine) => void;
}) {
  return (
    <div className="mt-md grid justify-items-start gap-sm">
      {list && list.wines.length > 0 ? (
        <ul className="w-full divide-y divide-rule">
          {list.wines.map((wine) => {
            const words = wineWords(wine), key = keyOf(wine), place = wine.venueName ?? "Your own cellar";
            const press = { "aria-label": `${act}: ${words}, ${place}, ${wine.volumeMl} ml`, disabled: busy !== null, onClick: () => onAct(wine) };
            return (
              <li key={key} className="flex flex-wrap items-center justify-between gap-sm py-sm">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="font-medium wrap-anywhere">{words}</p>
                  <p className="text-body-sm text-ink-soft wrap-anywhere">{place}, {wine.volumeMl} ml</p>
                </div>
                {!wine.canLink ? null : quiet ? <button type="button" aria-busy={busy === key || undefined} className={QUIET} {...press}>{act}</button>
                  : <PressButton size="sm" busy={busy === key} {...press}>{act}</PressButton>}
              </li>
            );
          })}
        </ul>
      ) : list ? <p className="text-control text-ink-soft">{empty}</p> : refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p>}
      {refused ? (
        <>
          <p role={refused.code === NOT_READY ? undefined : "alert"} className="text-control text-ink-soft">{refused.message}</p>
          {refused.code === NOT_READY ? null : <PressButton size="sm" onClick={retry}>Try again</PressButton>}
        </>
      ) : list?.next ? <PressButton size="sm" onClick={more}>Show more</PressButton> : null}
    </div>
  );
}
