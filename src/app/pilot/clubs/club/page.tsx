import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Club" };

export default function ClubPage() {
  return <NotReadyPage title="Club" />;
}
