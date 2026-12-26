"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";

import { SafetyList } from "./safety-list";
import { when } from "./safety-words";
import { useSafetyCommand } from "./use-safety-command";
import { useSafetyPages, type RowOf } from "./use-safety-pages";

const WORDS = {
  blocks: {
    title: "Blocked people", about: "While you’re signed in, you don’t see each other. We don’t tell them.", empty: "You haven’t blocked anyone.", older: "Show earlier blocks",
    since: "Blocked", undo: "Unblock", undoing: "Unblocking…", undone: "Your block has ended.", command: "unblock",
    warning: "This ends your block. A follow that ended with it does not come back.",
  },
  mutes: {
    title: "Muted people", about: "They are out of your lists. They can’t tell.", empty: "You haven’t muted anyone.", older: "Show earlier mutes",
    since: "Muted", undo: "Unmute", undoing: "Unmuting…", undone: "They are back in your lists.", command: "unmute", warning: null,
  },
} as const;

/** The people this person blocked or muted, and the way to undo it. */
export function HeldPeople({ view, accountId, check }: { view: "blocks" | "mutes"; accountId: string; check: unknown }) {
  const words = WORDS[view];
  const list = useSafetyPages({ view }, accountId, check);
  const { send, busy, problem } = useSafetyCommand(accountId);
  /** The person whose button was pressed last. */
  const [asked, setAsked] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  async function undo(memberId: string) {
    setAsked(memberId);
    setStatus("");
    if (!await send({ kind: words.command, memberId })) return;
    setSure(null);
    setStatus(words.undone);
    list.drop((row) => row.memberId === memberId);
    heading.current?.focus();
  }

  return (
    <SafetyList title={words.title} about={words.about} empty={words.empty} older={words.older} list={list} rowKey={(row) => row.memberId} heading={heading} status={status}>
      {(row) => (
        <Person
          row={row} words={words} busy={busy} working={busy && asked === row.memberId} sure={sure === row.memberId}
          problem={asked === row.memberId ? problem : null}
          onAsk={() => (words.warning === null ? void undo(row.memberId) : setSure(row.memberId))}
          onUndo={() => void undo(row.memberId)} onKeep={() => setSure(null)}
        />
      )}
    </SafetyList>
  );
}

function Person({ row, words, busy, working, sure, problem, onAsk, onUndo, onKeep }: {
  row: RowOf<"blocks">; words: (typeof WORDS)["blocks" | "mutes"]; busy: boolean; working: boolean; sure: boolean; problem: string | null;
  onAsk: () => void; onUndo: () => void; onKeep: () => void;
}) {
  const question = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasSure = useRef(sure);
  useEffect(() => {
    if (sure) question.current?.focus();
    else if (wasSure.current) button.current?.focus();
    wasSure.current = sure;
  }, [sure]);

  const since = `${words.since} ${when(row.at)}`;
  // A name is left out while its page can't be opened, so the time tells one such person from another.
  const who = row.name ? row.name.displayName : `someone whose name we can’t show, ${since.toLowerCase()}`;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <div className="min-w-0 flex-1 basis-40">
          {row.name ? <p className="font-medium wrap-anywhere">{row.name.displayName} <span className="font-normal text-ink-soft">@{row.name.handle}</span></p>
            : <p className="font-medium">We can’t show this person’s name now</p>}
          <p className="text-ink-soft">{since}</p>
        </div>
        {sure ? null : (
          <PressButton ref={button} size="sm" busy={working} disabled={busy} aria-label={`${words.undo} ${who}`} onClick={onAsk}>{working ? words.undoing : words.undo}</PressButton>
        )}
      </div>
      {sure ? (
        <div ref={question} tabIndex={-1} role="group" aria-label={`${words.undo} ${who}?`} className="mt-sm grid gap-sm rounded-card border border-rule p-md focus-ring">
          <p>{words.warning}</p>
          <div className="flex flex-wrap gap-xs">
            <PressButton tone="danger" busy={working} disabled={busy} onClick={onUndo}>{working ? words.undoing : words.undo}</PressButton>
            <PressButton disabled={busy} onClick={onKeep}>Keep the block</PressButton>
          </div>
        </div>
      ) : null}
      {problem ? <p role="alert" className="mt-sm text-risk-ink">{problem}</p> : null}
    </>
  );
}
