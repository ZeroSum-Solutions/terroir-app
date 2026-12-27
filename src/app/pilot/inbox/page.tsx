import type { Metadata } from "next";
import { NotReadyPage } from "../shell/not-ready-page";

export const metadata: Metadata = { title: "Inbox" };

export default function InboxPage() {
  return <NotReadyPage title="Inbox" />;
}
