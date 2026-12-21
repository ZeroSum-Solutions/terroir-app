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
      <p className="flex flex-wrap items-center gap-xs border-b border-rule bg-surface-sunken px-md py-xs text-body-sm text-ink-soft">
        <span className="rounded-pill border border-edge bg-surface px-xs py-3xs text-caption font-semibold uppercase tracking-wide text-ink">
          Sample data
        </span>
        <span>Every wine, venue and number in this tour is invented. Nothing you do here is saved.</span>
      </p>
      <TourStudio currentYear={currentYear} />
      <TourDemoPreviews />
    </div>
  );
}
