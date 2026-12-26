"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { MyMembership } from "@/domains/pilot/people/port";
import { cn } from "@/lib/utils";
import { useLeaveGuardWithWords } from "../setup/setup-api";
import { FailedRead } from "./failed-read";
import { FollowRow } from "./follow-row";
import { calledIn, VIEWS, WITHDRAWN, type FollowAct } from "./follow-words";
import { OK_NOTICE, RefusedLine, RISK_NOTICE } from "./form-parts";
import type { FollowView } from "./people-api";
import { useFocusTrail } from "./use-focus-trail";
import { useFollowActs } from "./use-follow-acts";
import { samePerson, useFollowList, type FollowItem } from "./use-follow-list";

const PAGE = "/pilot/people";
/** Those who wait for an answer come first. */
const ORDER: FollowView[] = ["requests", "followers", "following"];
const CHIP = "min-h-11 rounded-pill border px-md text-control font-medium focus-ring forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-solid forced-colors:aria-pressed:-outline-offset-4";

/** The reader's own three lists, one at a time. Nobody else can see any of them. */
export function FollowLists({ me, onSomeoneElse, onUnknown }: {
  me: Extract<MyMembership, { state: "joined" }>;
  /** `unknown`: something that was sent before still has no answer. */
  onSomeoneElse: (message: string, unknown: boolean) => void;
  /** True from sending until it is known what became of it. The page still knows it when these lists are gone. */
  onUnknown: (unknown: boolean) => void;
}) {
  const [view, setView] = useState<FollowView>("requests");
  const { act, acting, sending, heard, unknown, turnTo, lines } = useFollowActs(me, onSomeoneElse);
  const { shown, refused, turn, growing, showMore, readAgain, drop } = useFollowList(view, me, heard);
  const held = useLeaveGuardWithWords(sending, "Your answer is still being saved. Wait a moment, then leave.");
  const line = useRef<HTMLDivElement>(null), list = useRef<HTMLUListElement>(null);
  useEffect(() => onUnknown(unknown), [unknown, onUnknown]);
  const latest = useRef(turn);
  useEffect(() => { latest.current = turn; });

  // The answer takes the focus from the button that asked for it, which is gone or was busy. Someone who went on to another
  // part of the page stays there. While the page is held nothing in it can take the focus, so that waits.
  const pressed = useRef<Element | null>(null), answered = useRef(false);
  useEffect(() => {
    if (!answered.current || !line.current?.hasChildNodes() || line.current.closest("[hidden]")) return;
    answered.current = false;
    if (document.activeElement === document.body || document.activeElement === pressed.current) line.current.focus();
  });
  /** After "Show earlier ones" the first of the new rows, and after "Try again" the first of all. */
  const goTo = useRef<number | null>(null);
  useEffect(() => {
    if (goTo.current === null || shown === null) return;
    const row = list.current?.children[goTo.current] as HTMLElement | undefined;
    goTo.current = null;
    if (document.activeElement === document.body) row?.focus();
  }, [shown]);
  const trail = useFocusTrail();

  async function answer(item: FollowItem, what: FollowAct) {
    pressed.current = document.activeElement;
    const over = await act(item, what, view, () => latest.current);
    if (over === null) return;
    answered.current = true;
    if (over) drop(item, view);
    readAgain();
  }

  const { label, about, empty } = VIEWS[view];
  // Hidden names from the same minute are called the same.
  const names = shown?.people.map(calledIn) ?? [];
  const called = (name: string, index: number) => names.indexOf(name) === names.lastIndexOf(name) ? name : `${name}, row ${index + 1}`;
  return (
    <section aria-labelledby="follow-lists" tabIndex={-1} {...trail} className="grid gap-sm outline-none">
      <h2 id="follow-lists" className="font-serif text-subheading">Who follows whom</h2>
      <p className="text-control text-ink-soft">Only you can see these lists.</p>
      <div role="group" aria-labelledby="follow-lists" className="flex flex-wrap gap-xs">
        {ORDER.map((name) => (
          <button key={name} type="button" aria-pressed={name === view} onClick={() => { if (name !== view) { setView(name); turnTo(); } }}
            className={cn(CHIP, name === view ? "border-transparent bg-surface-inverse text-on-inverse" : "border-rule-strong bg-surface text-ink")}>{VIEWS[name].label}</button>
        ))}
      </div>
      {held}
      <div ref={line} tabIndex={-1} className="grid gap-xs outline-none empty:hidden">
        {lines(view).map((one) => "refused" in one ? <RefusedLine key={one.key} refused={one.refused} page={PAGE} />
          : <p key={one.key} role={one.ok ? "status" : "alert"} className={cn(one.ok ? OK_NOTICE : RISK_NOTICE, "wrap-anywhere")}>{one.text}</p>)}
      </div>
      <div tabIndex={-1} className="grid gap-sm outline-none">
        {shown === null ? refused ? null : <p role="status" className="text-control text-ink-soft">Loading…</p> : shown.people.length === 0 && !shown.next ? <p className="text-control text-ink-soft">{empty}</p> : (
          <>
            <p className="text-control text-ink-soft">{me.consent === "withdrawn" && view !== "following" ? WITHDRAWN : about}</p>
            <ul ref={list} aria-label={label} className="border-t border-rule">
              {shown.people.map((item, index) => (
                // A closed profile has no id, and its row has no state to mix up. With another date it is a new row, which asks again.
                <FollowRow key={item.person.state === "former" ? `former-${index}` : `${item.person.memberId} ${item.since}`} view={view} item={item} who={called(names[index], index)}
                  busy={sending} sending={acting !== null && samePerson(acting.item, item) ? acting.what : null} onAct={(what) => void answer(item, what)} />
              ))}
            </ul>
          </>
        )}
        <div tabIndex={-1} className="outline-none empty:hidden">
          {refused ? <FailedRead refused={refused} page={PAGE} onRetry={() => { goTo.current ??= 0; readAgain(); }} />
            : shown?.next ? <PressButton busy={growing} onClick={() => { goTo.current = shown.people.length; showMore(); }}>{growing ? "Loading…" : "Show earlier ones"}</PressButton> : null}
        </div>
      </div>
    </section>
  );
}
