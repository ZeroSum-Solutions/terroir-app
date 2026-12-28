"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { PressButton } from "@/components/terroir-ui/press-button";
import type { MarketCommand } from "@/domains/pilot/market/port";

import { useIsUnseen } from "./held-words";
import { isSame } from "./listing-check";
import { Problem } from "./market-answers";
import { NO_DOUBT, useMarketCommand, type ReadAgain } from "./use-market-command";

/** A step that another person feels or that can't be taken back, with what it asks first. */
export type AskedStep = { button: string; title: string; description: string; /** Stands below the description. */ more?: ReactNode; command: MarketCommand; primary?: boolean };
const textOf = ({ title, description, command }: AskedStep) => JSON.stringify([title, description, command]);

/** Buttons for steps that need a second yes. */
export function AskedSteps({ accountId, of, state, about, steps, onStart, onDone, onTaken, onRefused, children }: {
  accountId: string; /** What the steps are about, as the last read gave it. */ of: object; /** How that stands now. */ state: string;
  /** Tells these buttons from the same ones in other rows. */ about?: string; steps: readonly AskedStep[]; /** Takes away what was said about something before. */ onStart?: () => void;
  /** Reads it again. */ onDone: ReadAgain; /** Puts the focus where the reader goes on, because the button that was pressed goes with the step. */ onTaken: () => void;
  /** With each no, and with null once that is settled: for a place that stays when this goes with its row. */ onRefused?: (isUnsure: boolean | null) => void; /** Stands before the buttons. */ children?: ReactNode;
}) {
  const [asked, setAsked] = useState<AskedStep | null>(null);
  // What was carried out is over, also when it can't be read again: its buttons stay away until the next read. `isReplay`: that was at an earlier try.
  const [over, setOver] = useState<{ of: object; button: string; isReplay: boolean } | null>(null);
  const [taken, setTaken] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const { send, busy, problem, isUnsure, know, forget } = useMarketCommand(accountId);
  const isUnseen = useIsUnseen();
  const offers = (command: MarketCommand | null) => steps.some((step) => isSame(step.command, command));
  // Somebody else moved it, so the question on screen isn't what a yes would do. It goes, and never changes under a finger. It goes too while nobody can see it.
  if (asked && !busy && (isUnseen || !steps.some((step) => textOf(step) === textOf(asked)))) {
    setAsked(null);
    setTaken(taken + 1);
  }
  // The page shows what the first try did, so that needs no words any more, also when the same step can be taken again later.
  if (over?.isReplay && over.of !== of && !steps.some(({ button }) => button === over.button)) setOver(null);

  const latest = useRef(of), sent = useRef<MarketCommand | null>(null);
  /** How often the state has changed since the last no. */
  const moved = useRef({ state, times: 0 });
  useEffect(() => {
    latest.current = of;
    if (moved.current.state !== state) moved.current = { state, times: moved.current.times + 1 };
    // A doubt is over once the step that was sent can't be taken any more. In another state it still can only if it wasn't carried out, so then it's over too.
    // A no about the person goes when the state is another one. A no from Market stays beside the state that it brought, and goes with the next.
    if (problem === null || (!(isUnsure && !offers(sent.current)) && moved.current.times < (!isUnsure && problem.code.startsWith("MARKET_") ? 2 : 1))) return;
    const goes = !isUnsure || problem.code === "unknown", hadFocus = box.current?.querySelector("[role=alert]")?.contains(document.activeElement);
    if (isUnsure) know(); else forget();
    onRefused?.(null);
    if (goes && hadFocus) onTaken();
  });
  // After the dialog, which gives the focus back to its button.
  const seen = useRef(0);
  useEffect(() => {
    if (taken === seen.current) return;
    seen.current = taken;
    onTaken();
  });

  async function take(step: AskedStep) {
    onStart?.();
    setOver(null);
    sent.current = step.command;
    // Also after a no: it may not be what it was when the page was opened.
    const done = await send(step.command, onDone, (isDoubt) => { moved.current.times = 0; onRefused?.(isDoubt); });
    setAsked(null);
    if (!done) return;
    setOver({ of: latest.current, button: step.button, isReplay: done.replayed });
    setTaken((count) => count + 1);
    void onDone();
  }
  // The page may have been open for long, so what stands now is read while the person reads the question.
  const ask = (step: AskedStep) => { setAsked(step); void onDone(NO_DOUBT); };

  return (
    <div ref={box} className="grid justify-items-start gap-sm empty:hidden">
      {problem ? <Problem problem={problem} /> : null}
      {over?.isReplay && over.of !== of ? <p role="status" className="text-control">Your first try was saved, and this was changed again after that. Nothing was saved now.</p> : null}
      {over?.of === of ? <p role="status" className="text-control">{over.isReplay ? "Your first try was saved." : "Done."}</p> : children || steps.length > 0 ? (
        <div className="flex flex-wrap gap-sm empty:hidden">
          {children}
          {steps.map((step) => (
            <PressButton key={step.button} tone={step.primary ? "primary" : "secondary"} disabled={busy} aria-label={about && `${step.button}, ${about}`} onClick={() => ask(step)}>{step.button}</PressButton>
          ))}
        </div>
      ) : null}
      <ActionDialog
        open={asked !== null} title={asked?.title ?? ""} description={asked?.description ?? ""} confirmLabel={asked?.button ?? ""} cancelLabel="Not now" tone="neutral" busy={busy}
        onClose={() => setAsked(null)} onConfirm={() => { if (asked) void take(asked); }}
      >{asked?.more}</ActionDialog>
    </div>
  );
}
