import type { Metadata } from "next";
import { NotReadyPage } from "../../shell/not-ready-page";

export const metadata: Metadata = { title: "Chat" };

export default function ChatPage() {
  return <NotReadyPage title="Chat" />;
}
