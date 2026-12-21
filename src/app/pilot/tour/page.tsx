import type { Metadata } from "next";
import { connection } from "next/server";
import { TourDemoPreviews } from "./tour-demo-previews";
import { TourStudio } from "./tour-studio";

export const metadata: Metadata = {
  title: "Sample cellar tour",
  description: "Explore a sample collection and a dinner service with invented wines.",
  robots: { index: false, follow: false },
};

export default async function TourPage() {
  // Render per request so the sample windows and "Now" follow the calendar, not the build date.
  await connection();
  const currentYear = new Date().getFullYear();
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <div className="prism-banner-strip">
        <p className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-center gap-xs px-md py-1.5 text-center text-caption text-ink-soft lg:justify-start lg:px-xl">
          <span className="prism-glass-track inline-flex items-center gap-1.5 rounded-pill px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink">
            <span aria-hidden="true" className="prism-merlot-dot h-1.5 w-1.5 rounded-pill" />
            Sample data
          </span>
          <span>Every wine, venue and number in this tour is invented. Nothing you do here is saved.</span>
        </p>
      </div>
      <TourStudio currentYear={currentYear} />
      <TourDemoPreviews />
    </div>
  );
}
