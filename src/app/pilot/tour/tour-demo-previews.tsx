"use client";

import { useMemo } from "react";

import { buildDemoClosingShiftWindow } from "@/adapters/pilot/reconciliation";
import { CellarFitPreview } from "@/components/cellar-fit-preview";
import { VarianceReviewPanel } from "../count/variance-review";

/**
 * Sample-only previews mounted inside `/pilot/tour` under the Sample Data
 * banner so synthetic closing-shift and rack-fit demos stay out of live views.
 */
export function TourDemoPreviews() {
  const demoShiftView = useMemo(() => buildDemoClosingShiftWindow(), []);

  return (
    <section
      aria-label="Sample technical previews"
      className="mx-auto w-full max-w-[1500px] border-t border-rule px-md py-lg lg:px-xl"
    >
      <div className="flex flex-col gap-md">
        <details className="rounded-card border border-edge bg-surface p-md">
          <summary className="cursor-pointer font-medium">
            Closing-shift variance review (sample window)
          </summary>
          <div className="mt-md">
            <VarianceReviewPanel view={demoShiftView} />
          </div>
        </details>

        <details className="rounded-card border border-edge bg-surface p-md">
          <summary className="cursor-pointer font-medium">
            Mobile rack-fit preview (read-only sample)
          </summary>
          <div className="mt-md">
            <CellarFitPreview />
          </div>
        </details>
      </div>
    </section>
  );
}
