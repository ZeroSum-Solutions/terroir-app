"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { PressButton } from "@/components/terroir-ui/press-button";
import { isPageChat } from "@/domains/pilot/inbox/port";
import { wineWords, type WinesRead } from "@/domains/pilot/wines/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";

import { focusIsFree } from "../safety/free-focus";
import { SafetySheet } from "../safety/safety-sheet";
import { useSettledPress } from "../safety/settled-press";
import { mayPass } from "../setup/held-screen";
import type { Refused } from "../setup/setup-api";
import type { WinePanelProps } from "../shell/wine-panels";
import { readWine } from "../wines/wines-api";
import { giveWine, type ChosenWine } from "./chat/outbox";
import inbox from "./inbox.module.css";
import { chatHref, nameOf, type ChatRow } from "./inbox-words";
import { useSecondTapHeld } from "./second-tap-held";
import { stops, Stopped } from "./stopped";
import { useFocusKept } from "./use-focus-kept";
import { rowId, useInboxList } from "./use-inbox-list";
import styles from "./wine-choice.module.css";

const SOFT = "text-control text-ink-soft";
const never = () => false;

/** Takes this wine to one of the reader's chats, where it waits beside what they write. Nothing is sent from here. */
export function WinePanel({ wineId, editionId, accountId }: WinePanelProps) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  if (accountId === null) return null;
  const close = () => setOpen(false);
  return (
    <section aria-label="Send this wine">
      <PressButton ref={opener} aria-haspopup="dialog" onClick={() => setOpen(true)}>Send in a message</PressButton>
      {open ? <SafetySheet title="Choose a chat" opener={opener} onClose={close}><Chats wineId={wineId} editionId={editionId} accountId={accountId} onClose={close} /></SafetySheet> : null}
    </section>
  );
}

function Chats({ wineId, editionId, accountId, onClose }: { wineId: string; editionId: string | null; accountId: string; onClose: () => void }) {
  const { rows, more, task, problem, read } = useInboxList({ view: "chats" }, accountId, null, never);
  const { wine, refused, retry } = useWine(wineId, editionId);
  const router = useRouter();
  const list = useRef<HTMLUListElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const older = useRef<HTMLButtonElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const chats = rows?.filter((row): row is ChatRow => "state" in row && (row.state === "open" || (row.state === "waiting" && isPageChat(row)))) ?? [];
  const count = chats.length;
  /** What the reader asked for is there, with how many chats there were before. */
  const [came, setCame] = useState<{ after: number } | null>(null);
  // The list is read again by itself, which can put another chat under the finger.
  const settledPress = useSettledPress(`${chats.map(rowId)} ${problem?.words} ${wine?.words} ${more}`);
  useSecondTapHeld();
  // The button for more rests while it reads, and can go with what it brought.
  useEffect(() => {
    if (came === null || !(focusIsFree(older.current) || document.activeElement === said.current)) return;
    (list.current?.querySelectorAll<HTMLElement>("[data-row]")[came.after] ?? again.current ?? older.current ?? said.current)?.focus();
  }, [came]);

  // What has the focus can also go with a read that nobody asked for.
  const { around, asked } = useFocusKept(page, "[data-row]", (part) => {
    const row = part && list.current?.querySelector<HTMLElement>("[data-row]");
    (row ?? again.current ?? older.current ?? said.current ?? page.current?.querySelector<HTMLElement>("[data-heading]"))?.focus();
  });

  function take(chatId: string) {
    if (wine === null) return;
    const href = chatHref(chatId);
    const give = () => giveWine(accountId, `id=${chatId}`, wine);
    // Something typed on this page may ask to stay, and says so there. The sheet goes first, so that whoever stays is back at its button.
    flushSync(onClose);
    if (!requestWorkspaceNavigation(href)) return ifLeftAnyway(href, give);
    give();
    router.push(href);
  }
  async function readOn(part: "all" | "older") {
    await asked(read(part));
    setCame({ after: part === "older" ? count : 0 });
  }
  const stop = problem && stops(problem) ? problem : null;
  const failed = refused ? { words: refused.message, again: mayPass(refused) ? retry : null }
    : problem ? { words: problem.words, again: () => void readOn(problem.task === "older" ? "older" : "all") } : null;
  const isHere = wine !== null && rows !== null;
  const status = !isHere ? (failed ? "" : "Loading…") : count > 0 ? `${count === 1 ? "1 chat" : `${count} chats`}${more ? ", and there are more" : ""}.`
    : more ? "You can’t write in any of these chats now. There are more." : "You have no chat that you can write in yet.";
  return (
    <div {...around} className="grid gap-sm" onClickCapture={settledPress}>
      {stop ? <div role="alert"><Stopped refused={stop} onGo={onClose} /></div>
        : <p className="text-control wrap-anywhere">{wine ? wine.words : "This wine"} goes to the chat you choose, beside what you write there. Nothing is sent until you press Send.</p>}
      <div className={styles.actions}><PressButton onClick={onClose}>Close</PressButton></div>
      {stop ? null : <>
        <p ref={said} role="status" tabIndex={-1} className={`${SOFT} focus-ring`}>{status}</p>
        {isHere && count > 0 ? (
          <ul ref={list} aria-label="Your chats" className={styles.found}>
            {chats.map(({ chatId, other }) => (
              <li key={chatId}>
                <button type="button" data-row={chatId} className={`${styles.pick} focus-ring-inset`} onClick={() => take(chatId)}>
                  <bdi className="text-control font-medium">{nameOf(other)}</bdi>
                  {other.state === "member" ? <span className="text-body-sm text-ink-soft">@{other.handle}</span> : other.state === "club" || other.state === "page" ? <span className="text-body-sm text-ink-soft">{other.state === "club" ? "Club" : "Producer"}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {failed ? (
          <div className="grid justify-items-start gap-sm">
            <p role="alert" className={`${inbox.problem} text-control`}>{failed.words}</p>
            {/* The button goes while it tries, so the focus waits at the line that says how it stands. */}
            {failed.again ? <PressButton ref={again} size="sm" onClick={() => { said.current?.focus({ preventScroll: true }); failed.again?.(); }}>Try again</PressButton> : null}
          </div>
        ) : isHere && more ? <PressButton ref={older} size="sm" className="justify-self-start" busy={task === "older"} disabled={task !== null} onClick={() => void readOn("older")}>Show more chats</PressButton> : null}
        {isHere ? <p className={SOFT}>To write to somebody new, open their page and press “Write a message”. You can choose a wine there.</p> : null}
      </>}
    </div>
  );
}

/** The page asks to stay, and can offer to leave all the same. Whoever takes that finds what they had chosen. Going anywhere else ends it. */
function ifLeftAnyway(href: string, then: () => void): void {
  window.addEventListener("terroir:workspace-navigation", (event) => {
    const { destination, asked } = (event as CustomEvent<{ destination: string; asked?: boolean }>).detail;
    // After all the others have had their say.
    if (asked && destination === href) queueMicrotask(() => { if (!event.defaultPrevented) then(); });
  }, { once: true });
}

/** The wine by its names, which the page doesn't give its panels: they get ids only. */
function useWine(wineId: string, editionId: string | null) {
  const asked = `${wineId} ${editionId}`;
  const [read, setRead] = useState<{ asked: string; page: WinesRead<"wine"> | null; refused: Refused | null } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    void readWine(wineId, editionId, stop.signal).then((sent) => {
      if (!stop.signal.aborted) setRead({ asked, page: sent.ok ? sent.data.body : null, refused: sent.ok ? null : sent });
    });
    return () => stop.abort();
  }, [wineId, editionId, asked, tries]);
  // What was read for another vintage says nothing of this one.
  const { page = null, refused = null } = read?.asked === asked ? read : {};
  // A page or a vintage can have been merged into another one. The answer names that one.
  const vintage = page?.vintages.find((one) => one.editionId === page.editionId);
  const wine: ChosenWine | null = page && { wineId: page.wineId, editionId: vintage?.editionId ?? null, words: wineWords({ ...page, vintage: vintage?.vintage ?? null }) };
  return { wine, refused, retry: () => { setRead(null); setTries(tries + 1); } };
}
