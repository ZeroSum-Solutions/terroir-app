import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Safety" };

export default function SafetyPage() {
  return <NotReadyPage title="Safety" />;
}
