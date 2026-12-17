import type { Metadata } from "next";
import { CountScreen } from "@/lens/features/count/count-screen";

export const metadata: Metadata = { title: "Count" };

export default function Page() {
  return <CountScreen />;
}
