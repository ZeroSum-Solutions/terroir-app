import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Profile" };

export default function ProfilePage() {
  return <NotReadyPage title="Profile" />;
}
