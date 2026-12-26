import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Moderation desk" };

export default function SafetyDeskPage() {
  return <NotReadyPage title="Moderation desk" />;
}
