import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Clubs" };

export default function ClubsPage() {
  return <NotReadyPage title="Clubs" />;
}
