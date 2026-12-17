import type { Metadata } from "next";
import { WinesScreen } from "@/lens/features/wines/wines-screen";

export const metadata: Metadata = { title: "Wines" };

export default function Page() {
  return <WinesScreen />;
}
