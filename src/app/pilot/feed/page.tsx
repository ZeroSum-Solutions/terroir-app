import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Feed" };

export default function FeedPage() {
  return <NotReadyPage title="Feed" />;
}
