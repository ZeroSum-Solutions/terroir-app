import type { Metadata } from "next";
import { CollectorScreen } from "@/lens/features/collector/collector-screen";

export const metadata: Metadata = { title: "Collector" };

export default function Page() {
  return <CollectorScreen />;
}
