"use client";

import { Check, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { SAMPLE_COLLECTION, SAMPLE_VENUE } from "./sample-cellar";
import type { TourRole, TourScreen } from "./types";

export type RoleView = { name: string; venue: string; screens: TourScreen[]; intro: string };

/** Each role sees the same sample wines through a different set of screens. */
export const ROLES: Record<TourRole, RoleView> = {
  collector: {
    name: "Collector",
    venue: SAMPLE_COLLECTION,
    screens: ["cellar", "atlas", "insights"],
    intro: "Choose tonight's bottle and find it on the rack.",
  },
  owner: {
    name: "Owner",
    venue: SAMPLE_VENUE,
    screens: ["overview", "insights", "cellar", "service", "count"],
    intro: "Review margins and prepare for dinner service.",
  },
  manager: {
    name: "Manager",
    venue: SAMPLE_VENUE,
    screens: ["count", "cellar", "service", "insights"],
    intro: "Count a rack and resolve discrepancies.",
  },
  staff: {
    name: "Staff",
    venue: SAMPLE_VENUE,
    screens: ["service", "cellar"],
    intro: "Find a wine, open a bottle and log a pour.",
  },
};

export const ROLE_ORDER: TourRole[] = ["collector", "owner", "manager", "staff"];

type RolePickerProps = {
  role: TourRole;
  onPick: (role: TourRole) => void;
  onReset: () => void;
};

/** Body of the role sheet: one choice per role, then a way to start over. */
export function RolePicker({ role, onPick, onReset }: RolePickerProps) {
  return (
    <div>
      <p className="text-body-sm text-grey">
        Explore the same sample wines from four points of view. Nothing here touches a real cellar.
      </p>
      <ul className="mt-sm divide-y divide-rule border-y border-rule">
        {ROLE_ORDER.map((key) => {
          const view = ROLES[key];
          const current = key === role;
          return (
            <li key={key}>
              <button
                type="button"
                aria-pressed={current}
                onClick={() => onPick(key)}
                className={cn(
                  "flex min-h-11 w-full items-center justify-between gap-sm rounded-md px-xs py-md text-left focus-ring",
                  "hover:bg-wash",
                )}
              >
                <span className="min-w-0">
                  <span className="block text-control font-semibold text-ink">{view.name}</span>
                  <span className="mt-3xs block text-body-sm text-grey">{view.venue} · {view.intro}</span>
                </span>
                {current ? <Check size={20} aria-hidden="true" className="shrink-0 text-mark" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={onReset}
        className="mt-lg inline-flex min-h-11 items-center gap-xs rounded-pill border border-edge bg-surface px-md text-control font-medium text-ink hover:bg-surface-raised focus-ring"
      >
        <RotateCcw size={16} aria-hidden="true" />
        Reset demo
      </button>
    </div>
  );
}
