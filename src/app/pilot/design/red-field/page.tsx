import type { Metadata } from "next";
import { connection } from "next/server";
import { redScreen } from "../../red-field/model";
import { RedFieldStudio } from "../../red-field/studio";

export const metadata: Metadata = {
  title: "Red Field preview",
  robots: { index: false, follow: false },
  other: { "design-source": "Stash House: Vintry in motion, m_e8b2445765fc4bb28c4e54a07cd932ea, revision 2" },
};

export default async function RedFieldPreviewPage({ searchParams }: { searchParams: Promise<{ screen?: string | string[] }> }) {
  // Rendered per request, so the sample windows follow the calendar and not the build date.
  await connection();
  return <RedFieldStudio currentYear={new Date().getFullYear()} initialScreen={redScreen((await searchParams).screen)} />;
}
