import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Your profile" };

export default function MyProfilePage() {
  return <NotReadyPage title="Your profile" />;
}
