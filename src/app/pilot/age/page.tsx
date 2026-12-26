import type { Metadata } from "next";
import { ageReturnPath } from "@/lib/pilot/age-visit";
import { AgeScreen } from "./age-screen";

export const metadata: Metadata = { title: "Your age", robots: { index: false, follow: false } };

export default async function AgePage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  return <AgeScreen next={ageReturnPath((await searchParams).next)} />;
}
