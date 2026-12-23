import type { Metadata } from "next";
import { DiscoveryClient } from "./discovery-client";

export const metadata: Metadata = { title: "Find a wine" };

export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const key of ["businessId", "venueId", "tenantId"]) {
    const value = params[key];
    if (Array.isArray(value)) for (const v of value) query.append(key, v);
    else if (value !== undefined) query.append(key, value);
  }
  return <main className="mx-auto w-full min-w-0 max-w-(--container-prose) px-md pb-xl pt-sm text-ink wrap-anywhere sm:px-lg lg:pt-2xl [&_button]:touch-manipulation [&_input[type=checkbox]]:accent-mark">
    <h1 className="mb-sm font-serif text-[clamp(44px,13vw,72px)] leading-[0.95]">Find a wine</h1>
    <DiscoveryClient selectionQuery={query.size ? `?${query.toString()}` : ""} />
  </main>;
}
