import type { Metadata } from "next";
import { connection } from "next/server";
import { askPersona } from "../../red-field/ask/ask-model";
import { AskStudio } from "../../red-field/ask/ask-studio";

export const metadata: Metadata = {
  title: "Ask preview",
  robots: { index: false, follow: false },
  other: { "design-source": "Stash House: Vintry in motion, m_e8b2445765fc4bb28c4e54a07cd932ea, revision 2" },
};

export default async function AskPreviewPage({ searchParams }: { searchParams: Promise<{ as?: string | string[] }> }) {
  // Rendered per request, so the sample windows follow the calendar and not the build date.
  await connection();
  return <AskStudio currentYear={new Date().getFullYear()} initialPersona={askPersona((await searchParams).as)} />;
}
