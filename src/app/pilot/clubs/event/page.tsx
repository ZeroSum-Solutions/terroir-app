import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Tasting" };

export default function ClubEventPage() {
  return <NotReadyPage title="Tasting" />;
}
