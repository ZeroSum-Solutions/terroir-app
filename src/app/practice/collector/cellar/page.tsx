import { CellarScreen } from "@/lens/features/collector/cellar-screen";

export const metadata = { title: "Cellar" };

export default async function Page({ searchParams }: { searchParams: Promise<{ wine?: string }> }) {
  const { wine } = await searchParams;
  const query = typeof wine === "string" ? wine.slice(0, 120) : "";
  return <CellarScreen key={query} initialQuery={query} />;
}
