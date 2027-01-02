"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { focusIsFree } from "./free-focus";
import { readSafety } from "./safety-api";
import { indexSafetyRows, matchSafetySearch, type SafetyListFilterConfig } from "./safety-filters";
import { SafetyList } from "./safety-list";
import { SheetProblem } from "./safety-sheet";
import { when } from "./safety-words";
import { useSafetyCommand } from "./use-safety-command";
import { useSafetyPages, type RowOf } from "./use-safety-pages";

const WORDS = {
  blocks: {
    title: "Blocked people", about: "While you’re signed in, you don’t see each other. We don’t tell them.", empty: "You haven’t blocked anyone.", older: "Show earlier blocks",
    since: "Blocked", undo: "Unblock", undoing: "Unblocking…", undone: "Your block has ended.", noun: "block", command: "unblock", state: "blocked",
    warning: "This ends your block. A follow or a place in a club that ended with it does not come back.",
    searchLabel: "Search blocked people", clearSearchLabel: "Clear blocked people search", singular: "blocked person", plural: "blocked people",
  },
  mutes: {
    title: "Muted people", about: "They are out of your lists, with any message request from them. A chat you are both in stays, but in a club’s chat you don’t see what they write. They can’t tell.", empty: "You haven’t muted anyone.", older: "Show earlier mutes",
    since: "Muted", undo: "Unmute", undoing: "Unmuting…", undone: "Your mute has ended.", noun: "mute", command: "unmute", state: "muted", warning: null,
    searchLabel: "Search muted people", clearSearchLabel: "Clear muted people search", singular: "muted person", plural: "muted people",
  },
} as const;

type Row = RowOf<"blocks">;
const of = (name: Row["name"]) => (name ? ` of \u2068${name.displayName}\u2069` : "");
type Said = {
  words: string; /** Whose answer it waits for, so that nobody else's answer replaces it. */ waitsFor?: string;
  /** It tells how things are and not what has happened, so it may be wrong once the list is read again. */ ages?: boolean;
};

/** The people this person blocked or muted, and the way to undo it. */
export function HeldPeople({ view, accountId, check }: { view: "blocks" | "mutes"; accountId: string; check: unknown }) {
  const words = WORDS[view];
  const list = useSafetyPages({ view }, accountId, check);
  const { send, busy, problem, code, reset } = useSafetyCommand(accountId);
  /** The person whose button was pressed last. */
  const [asked, setAsked] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [said, setSaid] = useState<Said>({ words: "" });
  const [checked, setChecked] = useState(check);
  if (checked !== check) {
    setChecked(check);
    // What has ended stays: the answer may have come while nobody was looking.
    if (said.ages) setSaid({ words: "" });
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const loadedIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    loadedIds.current = new Set((list.rows ?? []).map((row) => row.memberId));
  }, [list.rows]);

  const textOf = useMemo(
    () => (row: Row) => `${row.name ? `${row.name.displayName} @${row.name.handle} ${row.name.handle}` : "We can’t show this person’s name now"} ${words.since} ${when(row.at)}`,
    [words.since],
  );
  const visibleIds = useMemo(() => {
    if (list.rows === null) return null;
    const matched = matchSafetySearch(indexSafetyRows(list.rows, (row) => row.memberId, textOf), query);
    return new Set(matched.map((entry) => entry.key));
  }, [list.rows, textOf, query]);
  if (sure !== null && visibleIds !== null && !visibleIds.has(sure)) setSure(null);

  const rowOf = (memberId: string) => heading.current?.closest("section")?.querySelector(`[data-row="${CSS.escape(memberId)}"]`) ?? null;

  async function undo(memberId: string) {
    // Somebody on the list whose last answer never came. What is said about it goes with this press.
    const unsure = code === "unknown" ? list.rows?.find((row) => row.memberId === asked) : undefined;
    setAsked(memberId);
    setSaid({ words: "" });
    const done = await send({ kind: words.command, memberId });
    if (done) ended(memberId, words.undone);
    if (unsure && !(done && unsure.memberId === memberId)) await findOut(unsure);
  }

  /** Takes the row away, says why, and goes on at the next person, whose row takes its place. */
  function ended(memberId: string, why: string) {
    const row = rowOf(memberId);
    const next = (row?.nextElementSibling ?? row?.previousElementSibling ?? heading.current) as HTMLElement | null;
    const stayed = row !== null && focusIsFree(row);
    loadedIds.current.delete(memberId);
    setSure((now) => (now === memberId ? null : now));
    setSaid({ words: why });
    list.drop((one) => one.memberId === memberId);
    if (stayed) next?.focus({ preventScroll: true });
  }

  /** After an answer that never came: asks whether the block still stands, and takes the row away when it does not. */
  async function findOut({ memberId, name }: Row) {
    const now = await readSafety({ view: "relation", memberId }, accountId, new AbortController().signal);
    const over = `Your ${words.noun}${of(name)} had already ended. You can ${words.noun} them again on their profile.`;
    if (now.ok && !now.value[words.state] && loadedIds.current.has(memberId)) return ended(memberId, over);
    setSaid((last) => (last.waitsFor !== memberId ? last
      : now.ok && now.value[words.state] ? { words: `Your ${words.noun}${of(name)} still stands.`, ages: true } : { words: now.ok ? over : "" }));
    if (!now.ok) void list.read("all");
  }

  function keep(row: Row) {
    setSure(null);
    // A problem with somebody else stays with them.
    if (asked !== row.memberId) return;
    reset();
    if (code !== "unknown") return;
    setSaid({ words: `Checking if your ${words.noun}${of(row.name)} still stands…`, waitsFor: row.memberId });
    void findOut(row);
  }

  const filter = useMemo<SafetyListFilterConfig<Row>>(() => ({
    searchLabel: words.searchLabel,
    placeholder: "Name, handle or date",
    clearSearchLabel: words.clearSearchLabel,
    singular: words.singular,
    plural: words.plural,
    textOf,
    query,
    onQuery: setQuery,
  }), [words, textOf, query]);

  return (
    <SafetyList
      title={words.title} about={words.about} empty={words.empty} older={words.older} list={list} heading={heading}
      status={said.words} change={`${sure} ${problem} ${busy}`}
      filter={filter}
      problemFor={asked !== null && problem !== null ? { key: asked, words: problem } : null}
    >
      {(row) => (
        <Person
          row={row} words={words} busy={busy} working={busy && asked === row.memberId} sure={sure === row.memberId} asking={sure !== null}
          problem={asked === row.memberId ? problem : null}
          onAsk={() => (words.warning === null ? void undo(row.memberId) : setSure(row.memberId))}
          onUndo={() => void undo(row.memberId)} onKeep={() => keep(row)}
        />
      )}
    </SafetyList>
  );
}

function Person({ row, words, busy, working, sure, asking, problem, onAsk, onUndo, onKeep }: {
  row: Row; words: (typeof WORDS)["blocks" | "mutes"]; busy: boolean; working: boolean; sure: boolean; /** The question is open, here or for another person. */ asking: boolean; problem: string | null;
  onAsk: () => void; onUndo: () => void; onKeep: () => void;
}) {
  const question = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasSure = useRef(sure);
  useEffect(() => {
    if (sure) question.current?.focus();
    else if (wasSure.current && !asking) button.current?.focus();
    wasSure.current = sure;
  }, [sure, asking]);

  const since = `${words.since} ${when(row.at)}`;
  // A name is left out while its page can't be opened, so the time tells one such person from another.
  const who = row.name ? row.name.displayName : `someone whose name we can’t show, ${since.toLowerCase()}`;
  // Before the button, so that the next stop after it is the button to press again.
  const failed = problem ? <div className="basis-full"><SheetProblem>{problem}</SheetProblem></div> : null;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div className="min-w-0 flex-1 basis-40">
          {row.name ? <p className="font-medium wrap-anywhere"><bdi>{row.name.displayName}</bdi> <span className="font-normal text-ink-soft">@{row.name.handle}</span></p>
            : <p className="font-medium">We can’t show this person’s name now</p>}
          <p className="text-ink-soft">{since}</p>
        </div>
        {sure ? null : (
          <>
            {failed}
            <PressButton ref={button} size="sm" busy={working} disabled={busy} aria-label={`${words.undo} ${who}`} onClick={onAsk}>{working ? words.undoing : words.undo}</PressButton>
          </>
        )}
      </div>
      {sure ? (
        <div ref={question} tabIndex={-1} role="group" aria-label={`${words.undo} ${who}?`} className="mt-sm grid gap-sm rounded-card border border-rule p-md focus-ring">
          <p>{words.warning}</p>
          {failed}
          <div className="flex flex-wrap gap-xs">
            <PressButton tone="danger" busy={working} disabled={busy} onClick={onUndo}>{working ? words.undoing : words.undo}</PressButton>
            <PressButton disabled={busy} onClick={onKeep}>Keep the block</PressButton>
          </div>
        </div>
      ) : null}
    </>
  );
}
