import { ChevronDown } from "lucide-react";

import { buildDemoClosingShiftWindow } from "@/adapters/pilot/reconciliation";
import { CellarFitPreview } from "@/components/cellar-fit-preview";
import { VarianceReviewPanel } from "../count/variance-review";

/**
 * Sample-only previews mounted inside `/pilot/tour` under the Sample Data
 * banner so synthetic closing-shift and rack-fit demos stay out of live views.
 * Built on the server: the sample window uses Node's crypto, which in the
 * browser is a 450 KB stand-in that also trips the page's content policy.
 */
export function TourDemoPreviews() {
  const demoShiftView = buildDemoClosingShiftWindow();

  return (
    <section
      aria-label="More samples"
      className="mx-auto w-full max-w-[1440px] border-t border-rule/80 px-md py-xl lg:px-xl"
    >
      <div className="mb-md flex items-center justify-between gap-sm">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-grey">
          More samples
        </p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-md lg:grid-cols-2">
        <details className="tour-disclosure prism-card tour-bento rounded-[24px] hover:border-rule-strong">
          <summary className="focus-ring flex min-h-14 cursor-pointer items-center justify-between gap-sm rounded-[24px] px-lg py-md">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-body font-semibold text-ink">
                How two counts compare (sample)
              </span>
              <span className="text-caption text-grey">What was expected, what was counted and what may explain the gap</span>
            </span>
            <span aria-hidden="true" className="prism-glass-btn inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-ink-soft">
              <ChevronDown size={16} className="tour-chevron transition-transform" />
            </span>
          </summary>
          <div className="border-t border-rule/80 px-lg pb-lg pt-md">
            <VarianceReviewPanel view={demoShiftView} timeZone="UTC" />
          </div>
        </details>

        <details className="tour-disclosure prism-card tour-bento rounded-[24px] hover:border-rule-strong">
          <summary className="focus-ring flex min-h-14 cursor-pointer items-center justify-between gap-sm rounded-[24px] px-lg py-md">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-body font-semibold text-ink">
                Mobile rack-fit preview (read-only sample)
              </span>
              <span className="text-caption text-grey">Responsive bin density preview</span>
            </span>
            <span aria-hidden="true" className="prism-glass-btn inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-pill text-ink-soft">
              <ChevronDown size={16} className="tour-chevron transition-transform" />
            </span>
          </summary>
          <div className="border-t border-rule/80 px-lg pb-lg pt-md">
            <CellarFitPreview />
          </div>
        </details>
      </div>
    </section>
  );
}
