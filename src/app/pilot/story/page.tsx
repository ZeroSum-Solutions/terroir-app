import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Wine stories" };

export default function StoryPage() {
  return <NotReadyPage title="Wine stories" />;
}
