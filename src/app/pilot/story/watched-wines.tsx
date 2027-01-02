"use client";

import { useCallback, useEffect, useRef, useState, type Ref } from "react";
import Link from "next/link";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StoryRead } from "@/domains/pilot/story/port";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { guarded } from "@/lib/pilot/guarded-link";
import { recheckAccount } from "@/lib/pilot/page-account";

import { heldAccount, useSignedInAccount } from "../account/use-signed-in-account";
import { focusIsFree } from "../safety/free-focus";
import { useSettledPress } from "../safety/settled-press";
import { HeldScreen } from "../setup/held-screen";
import { CARD, PRIMARY_LINK } from "../setup/setup-api";
import { readStory, type Refused } from "./story-api";
import { dateWords } from "./story-words";
import styles from "./story.module.css";
import { useWatch } from "./use-watch";
import { newWords, WAY_ON } from "./watch-bar";
import { filterWatched, WatchedFilterBar } from "./watched-filter";

/** The signed-in person's watched wines, for the account the server names. The list goes out of sight while that is asked again. */
export function WatchedWines() {
  const { state, reload } = useSignedInAccount();
  const [checked, setChecked] = useState<{ state: typeof state; count: number }>({ state, count: 0 });
  if (state.kind === "ready" && checked.state !== state) setChecked({ state, count: checked.count + 1 });
  const known = heldAccount(state);
  if (state.kind === "signed-out") {
    return (
      <section className={CARD}>
        <h2 className="font-serif text-subheading">You’re signed out</h2>
        <p className="mt-xs text-control text-ink-soft">Sign in to see the wines you watch. Anyone can read a wine’s story on its page.</p>
        {/* Plain link: /login is a document-only entrance. */}
        <a href="/login" className={`mt-md ${PRIMARY_LINK}`}>Sign in</a>
      </section>
    );
  }
  if (state.kind === "unavailable") return <Failed words="We can’t show which account is signed in right now." onRetry={reload} />;
  if (known === null) return <p role="status" className="text-control text-ink-soft">Checking who is signed in…</p>;
  return <HeldScreen held={state.kind === "loading" ? { message: null } : null} onRetry={reload}><Mine key={known.accountId} accountId={known.accountId} check={checked.count} /></HeldScreen>;
}

function Failed({ words, onRetry, button }: { words: string; onRetry: () => void; button?: Ref<HTMLButtonElement> }) {
  return <div className={styles.panel}><p role="alert" className={styles.alert}>{words}</p><PressButton ref={button} onClick={onRetry}>Try again</PressButton></div>;
}

type Row = StoryRead<"watched">["rows"][number];
/** For the middle of a sentence. */
const nameOf = ({ wine }: Row) => (wine === null ? "a hidden wine" : `${wine.producer} ${wine.name}`);

/** `check` grows each time the account was confirmed, and then the list is read again: something may be new. */
function Mine({ accountId, check }: { accountId: string; check: number }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [said, setSaid] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [isStopping, setIsStopping] = useState(false);
  const wasStopping = useRef(false);
  /** Grows when "Try again" has its answer. */
  const [retried, setRetried] = useState(0);
  /** Asked to go, without a clear answer: the next list that comes tells. */
  const doubted = useRef<Row | null>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [onlyNew, setOnlyNew] = useState(false);
  const reading = useRef<AbortController | null>(null);
  const rechecked = useRef(false);
  const { send, problem } = useWatch(accountId);
  // What is new comes first. In each part the order stays: the last one watched on top.
  const fresh = rows ? rows.filter((row) => row.watch.newCount > 0) : [];
  const rest = rows ? rows.filter((row) => row.watch.newCount === 0) : [];
  const ordered = [...fresh, ...rest];
  const hasFilter = query.trim() !== "" || onlyNew;
  const visible = hasFilter ? filterWatched(ordered, query, onlyNew) : ordered;
  // The next row moves up to where the finger is. A list that was read again without a change moves nothing, so its rows stay ready.
  const settledPress = useSettledPress(`${visible.map(({ wineId, watch }) => `${wineId} ${watch.newCount > 0}`)} ${onlyNew} ${refused?.words} ${problem?.words}`);

  const read = useCallback(async () => {
    reading.current?.abort();
    const stop = new AbortController();
    reading.current = stop;
    const got = await readStory({ view: "watched" }, accountId, stop.signal).catch(() => null);
    if (got === null || stop.signal.aborted) return;
    setRefused(got.ok ? null : got);
    // After no answer the old list stays, and the page says that it may be old. After a refusal it goes.
    if (got.ok) {
      const row = doubted.current;
      doubted.current = null;
      setRows(got.value.rows);
      if (row && got.value.rows.every((one) => one.wineId !== row.wineId)) setSaid(`You stopped watching ${nameOf(row)}.`);
    } else if (got.code !== "unknown") setRows(null);
    const isDoubted = !got.ok && (got.code === ACCOUNT_CHANGED || got.code === "SETUP_AUTH_REQUIRED");
    // Asked once: if the server keeps naming somebody else, the words stay on screen instead of a page that asks for ever.
    if (isDoubted && !rechecked.current) recheckAccount();
    rechecked.current = isDoubted;
  }, [accountId]);

  useEffect(() => {
    let left = false;
    queueMicrotask(() => { if (!left) void read(); });
    return () => { left = true; reading.current?.abort(); };
  }, [read, check]);

  async function stop(row: Row) {
    setAsked(row.wineId);
    setIsStopping(true);
    const sent = await send({ kind: "unwatch", wineId: row.wineId });
    // After no clear answer the list itself tells whether it is over.
    doubted.current = sent === "unknown" ? row : null;
    if (sent === "unknown") await read();
    setIsStopping(false);
    if (sent !== true) return;
    setSaid(`You stopped watching ${nameOf(row)}.`);
    setRows((before) => before?.filter((one) => one.wineId !== row.wineId) ?? null);
    // A read that began before this one would bring the row back.
    void read();
  }
  // The button was busy and lost the focus. If its row went too, the reader goes on at the top of the list.
  useEffect(() => {
    if (wasStopping.current && !isStopping && focusIsFree(null, heading.current)) {
      (list.current?.querySelector<HTMLElement>(`[data-wine="${asked}"] button`) ?? heading.current)?.focus({ preventScroll: true });
    }
    wasStopping.current = isStopping;
  }, [asked, isStopping]);
  async function readAgain() {
    // The button goes while the list is read.
    heading.current?.focus({ preventScroll: true });
    setRefused(null);
    await read();
    setRetried((before) => before + 1);
  }
  useEffect(() => {
    const place = retry.current ?? heading.current;
    if (retried > 0 && focusIsFree(null, place)) place?.focus({ preventScroll: true });
  }, [retried]);

  const wayOn = refused && WAY_ON[refused.code];
  if (refused && wayOn) return <section className={CARD}><p className="text-control">{refused.words}</p><Link href={wayOn.href} onClick={guarded(wayOn.href)} className={`mt-md ${PRIMARY_LINK}`}>{wayOn.words}</Link></section>;
  if (refused?.code === "not_ready") return <p className="text-control text-ink-soft">{refused.words}</p>;
  const failed = refused ? <Failed words={refused.words} button={retry} onRetry={() => void readAgain()} /> : null;
  if (rows === null) return failed ?? <p role="status" className="text-control text-ink-soft">Loading your wines…</p>;
  const problemHidden = Boolean(
    problem && !isStopping && asked
    && ordered.some((row) => row.wineId === asked)
    && !visible.some((row) => row.wineId === asked),
  );

  function clearFilter() {
    setQuery("");
    setOnlyNew(false);
    (ordered.length > 1 ? filterInput.current : heading.current)?.focus({ preventScroll: true });
  }

  return (
    <div className="grid gap-md">
      {failed}
      <section className={styles.panel}>
        <h2 ref={heading} tabIndex={-1} className="font-serif text-subheading focus-ring">{fresh.length > 0 ? (rows.length === 1 ? "New about this wine" : `New about ${fresh.length} of ${rows.length} wines`) : rows.length > 0 ? "Nothing new" : "You don’t watch any wines"}</h2>
        <p role="status" className={`${styles.quiet} ${styles.status}`}>{said}</p>
        <WatchedFilterBar
          rows={ordered}
          inputRef={filterInput}
          fallbackFocus={heading}
          query={query}
          onQuery={setQuery}
          onlyNew={onlyNew}
          onOnlyNew={setOnlyNew}
          shown={visible.length}
        />
        {problemHidden && problem ? <p role="alert" className={styles.alert}>{problem.words}</p> : null}
        {rows.length === 0 ? <><p className={styles.quiet}>Open a wine and choose “Watch this wine”. When something is added to its story, you’ll see it here.</p><Link href="/pilot/wines" onClick={guarded("/pilot/wines")} className={PRIMARY_LINK}>Find a wine</Link></> : visible.length === 0 && hasFilter ? (
          <div className="grid justify-items-start gap-sm">
            <p className={styles.quiet}>No watched wine matches this filter.</p>
            <button
              type="button"
              onClick={clearFilter}
              className="min-h-11 rounded-pill border border-edge bg-surface px-md text-body-sm font-medium text-ink transition-colors hover:border-ink focus-ring"
            >
              Clear filter
            </button>
          </div>
        ) : (
          <ul ref={list} className={styles.entries} onClickCapture={settledPress}>
            {visible.map((row) => (
              <li key={row.wineId} data-wine={row.wineId} className={styles.watched}>
                <div className={styles.about}>
                  {row.wine === null ? <p className={styles.name}>This wine’s page is hidden right now</p>
                    : <Link href={`/pilot/wines?id=${row.wineId}`} onClick={guarded(`/pilot/wines?id=${row.wineId}`)} className={`${styles.wine} focus-ring`}><span dir="auto" className={styles.quiet}>{row.wine.producer}</span>{" "}<span dir="auto" className={styles.name}>{row.wine.name}</span></Link>}
                  <p className={styles.facts}>{row.watch.newCount > 0 ? <><span className={styles.new}>{newWords(row.watch.newCount)}</span>{" "}</> : null}<span>Watched since <bdi>{dateWords(row.watch.since)}</bdi></span></p>
                </div>
                <PressButton size="sm" aria-label={`Stop watching ${nameOf(row)}`} busy={isStopping && asked === row.wineId} disabled={isStopping} onClick={() => void stop(row)}>Stop watching</PressButton>
                {problem && !isStopping && asked === row.wineId ? <p role="alert" className={`${styles.alert} ${styles.whole}`}>{problem.words}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
