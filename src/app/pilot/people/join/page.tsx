import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Join Terroir" };

export default function JoinPage() {
  return <NotReadyPage title="Join Terroir" />;
}
