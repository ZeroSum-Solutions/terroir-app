"use client";

import type { CSSProperties, ReactNode } from "react";
import { motion } from "motion/react";
import { Check } from "lucide-react";
import { PressButton } from "@/lens/ui/press-button";
import { motionTransition } from "@/components/terroir-ui/motion";
import { useTerroirReducedMotion } from "@/components/terroir-ui/use-reduced-motion";
import type { Card } from "@/lens/core/cards";
import { useDemoStore } from "@/lens/core/use-demo-store";
import { CardFrame } from "./card-frame";
import { BottleStand } from "./photo";
import { useHydrated } from "./use-hydrated";

export type ProposalStatus = "waiting" | "received" | "logged" | "opened" | "poured" | "served" | "not_now" | "refused_by_stock" | "out_of_date" | "undone";
export const STATUS_TEXT: Record<ProposalStatus, string> = {
  waiting: "Waiting for you", received: "Received", logged: "Logged", opened: "Opened", poured: "Poured", served: "Served", not_now: "Not now",
  refused_by_stock: "Refused by stock", out_of_date: "Out of date: the product changed", undone: "Undone",
};
/** Done states read as a black pill with a tick; risk states in the ultraviolet risk ink; the rest in plain ink. */
const DONE: ReadonlySet<ProposalStatus> = new Set(["received", "logged", "opened", "poured", "served"]);
const STATUS_TONE: Record<ProposalStatus, string> = {
  waiting: "text-ink", received: "btn-ink", logged: "btn-ink", opened: "btn-ink", poured: "btn-ink", served: "btn-ink",
  not_now: "text-ink-mute", refused_by_stock: "text-risk-ink", out_of_date: "text-risk-ink", undone: "text-ink-mute",
};
/** The lens springs from below onto the field with a little overshoot: the one moving object. */
const LENS_SPRING = { type: "spring", stiffness: 240, damping: 15, mass: 0.9 } as const;
export type UncertainField = { label: string; value: string; note: string };
export type ChangeRow = { label: string; before: number | null; after: number | null; unit: string };

/** True while the store still offers Undo for this operation. After the 10 seconds the card must not promise it. */
export function useUndoOpen(operationId: string | undefined): boolean {
  const { state, undoSecondsLeft } = useDemoStore();
  return Boolean(operationId) && state.undo?.operationId === operationId && undoSecondsLeft > 0;
}

const figure = (value: number | null) => value === null ? "Unknown" : String(value);

type Props = {
  card: Pick<Card, "id" | "kind" | "source">; caption: string; status: ProposalStatus; title: string; subtitle?: ReactNode;
  uncertain?: UncertainField[]; rows?: ChangeRow[]; why: string; confirmLabel: string; actionable: boolean;
  onConfirm: () => void; onNotNow: () => void;
  /** Proposal-specific controls and figures (a pour size, gauges), shown after the change rows. */
  children?: ReactNode;
  /** Shown after the actions, for example a fresh-proposal choice after a refusal. */
  footer?: ReactNode;
  confirmDisabled?: boolean;
  /** One plain line that says why Confirm is waiting. Shown only while Confirm is disabled. */
  confirmReason?: string;
  /** For a proposal that sits inside another card, so card-<kind> stays unique. */
  testId?: string;
  /** The one wine this proposal is about: a generic bottle of its style stands at the card's right edge. */
  wineId?: string | null;
};

/** Every stock change: fields to check (under the lens) first, before and after, one why line, Confirm bottom right. */
export function ProposalCard({ card, caption, status, title, subtitle, uncertain = [], rows = [], why, confirmLabel, actionable, onConfirm, onNotNow,
  children, footer, confirmDisabled = false, confirmReason = "Confirm waits until every field above is filled in.", testId, wineId = null }: Props) {
  const reduced = useTerroirReducedMotion();
  // The server and hydration render cannot know the motion preference: a card mounted then starts still.
  // Cards mounted later (a new answer, a client navigation) know it and spring in unless motion is reduced.
  const hydrated = useHydrated();
  const still = reduced || !hydrated;
  const done = DONE.has(status);
  // Fields to check show only while the proposal can still be confirmed: waiting, or put back and confirmable again.
  const open = status === "waiting" || actionable;
  const fields = open ? uncertain : [];
  const checks = fields.length;
  return (
    <CardFrame card={card} caption={caption} testId={testId}>
      <div className="flex gap-sm">
        <div className="min-w-0 flex-1">
          <div className="flex min-h-7 flex-wrap items-center gap-xs">
            <motion.p key={status} data-testid="proposal-status" role="status"
              initial={still ? false : { scale: 0.7 }} animate={{ scale: 1 }} transition={motionTransition(reduced, "press")}
              className={`inline-flex origin-left items-center gap-3xs text-body-sm font-semibold ${STATUS_TONE[status]} ${done ? "relative min-h-7 rounded-pill ps-xs pe-sm" : ""}`}>
              {done ? <Check size={14} strokeWidth={2.5} aria-hidden="true" /> : <span aria-hidden="true" className="size-2 rounded-full bg-current" />}{STATUS_TEXT[status]}
            </motion.p>
            {checks > 0 ? <span className="inline-flex items-center gap-3xs text-body-sm font-semibold text-ink"><span className="uv-counter">{checks}</span>to check</span> : null}
          </div>
          <h3 className="mt-xs font-display text-heading-sm leading-tight tracking-tight text-ink">{title}</h3>
          {subtitle ? <div className="mt-3xs text-body-sm text-ink-soft">{subtitle}</div> : null}
        </div>
        <BottleStand wineId={wineId} />
      </div>
      {fields.length > 0 ? (
        <ul aria-label="Fields to check" className="mt-sm grid">
          {fields.map((field) => (
            <li key={field.label} className="grid grid-cols-[72px_minmax(0,1fr)] items-center gap-x-sm border-t border-hairline pt-xs pb-sm">
              <span className="text-body-sm font-medium text-ink-mute"><span className="sr-only">Uncertain </span>{field.label}</span>
              <motion.div className="lens" style={{ "--lens-size": "84px" } as CSSProperties}
                initial={still ? false : { scaleX: 0.42, scaleY: 0.5, y: 64 }} animate={{ scaleX: 1, scaleY: 1, y: 0 }}
                transition={reduced ? { duration: 0 } : LENS_SPRING}>
                <span className="lens-shadow" aria-hidden="true" />
                <span className="lens-glass" aria-hidden="true" />
                <span className="lens-rim" aria-hidden="true" />
                <span className="lens-word">Check</span>
                <span className={`lens-value font-figure tabular ${field.value.length > 5 ? "text-body-sm" : ""}`}>{field.value}</span>
              </motion.div>
              <p className="col-start-2 mt-xs text-body-sm text-ink-soft">{field.note}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {rows.length > 0 ? (
        <dl className="mt-sm grid">
          {rows.map((row) => (
            <div key={row.label} className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-sm border-t border-hairline">
              <dt className="min-w-0 text-body-sm font-medium text-ink-mute">{row.label}</dt>
              <dd className="font-figure text-body tabular">
                <span className="text-ink-soft">{figure(row.before)}</span><span aria-label=" becomes " className="text-ink-mute"> → </span><span className="font-semibold text-ink">{figure(row.after)}</span> <span className="text-body-sm text-ink-soft">{row.unit}</span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {children}
      <p className="mt-sm text-body-sm text-ink-soft">{why}</p>
      {actionable ? (
        <div className="mt-md">
          <div className="flex flex-wrap items-center gap-xs">
            <PressButton data-testid="proposal-not-now" onClick={onNotNow}>Not now</PressButton>
            <PressButton data-testid="proposal-confirm" tone="primary" disabled={confirmDisabled} onClick={onConfirm} className="flex-1 whitespace-nowrap">{confirmLabel}</PressButton>
          </div>
          {confirmDisabled ? <p className="mt-xs text-end text-body-sm text-ink-soft">{confirmReason}</p> : null}
        </div>
      ) : null}
      {footer}
    </CardFrame>
  );
}
